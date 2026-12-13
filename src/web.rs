use std::fs::{File, Permissions};
use std::future::Future;
use std::io::{self, Write};
use std::net::{Ipv4Addr, SocketAddr};
use std::os::unix::fs::PermissionsExt;
use std::sync::Arc;
use std::time::{Duration, Instant};

use axum::Router;
use axum::body::Body;
use axum::extract::{
    DefaultBodyLimit, Multipart, Path, Request, State,
    multipart::{Field, MultipartError},
};
use axum::http::{HeaderMap, HeaderName, HeaderValue, Method, StatusCode, header};
use axum::middleware::{self, Next};
use axum::response::{Html, IntoResponse, Response};
use axum::routing::{get, post};
use keyvault::{Error, Progress, decrypt_file_with_progress, encrypt_file_with_progress};
use tokio::io::{AsyncWriteExt, DuplexStream};
use tokio::net::TcpListener;
use tokio::signal::unix::{SignalKind, signal};
use tokio::sync::{Mutex, mpsc};
use tokio::task::JoinHandle;
use tokio_util::io::ReaderStream;
use zeroize::Zeroizing;

const PASSPHRASE_LIMIT: usize = 1024;
const ACTIVITY_MEDIA_TYPE: &str = "application/vnd.keyvault.activity";
const INVALID_UPLOAD: WebError = (StatusCode::BAD_REQUEST, "Choose one file and try again.");
const TRANSFER_FAILED: WebError = (
    StatusCode::INTERNAL_SERVER_ERROR,
    "Keyvault could not process the file. Check available disk space and try again.",
);
type WebError = (StatusCode, &'static str);
type Transfer = Result<(File, u64), WebError>;

#[derive(Clone)]
struct WebState {
    host: Arc<str>,
    origin: Arc<str>,
    operation: Arc<Mutex<()>>,
}

pub(crate) fn serve() -> io::Result<()> {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?
        .block_on(async {
            let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await?;
            let address = listener.local_addr()?;
            let mut interrupt = signal(SignalKind::interrupt())?;
            writeln!(
                io::stdout(),
                "Open http://{address}/ in your browser. Press Ctrl-C to stop."
            )?;
            axum::serve(listener, router(address))
                .with_graceful_shutdown(async move {
                    interrupt.recv().await;
                })
                .await
        })
}

fn router(address: SocketAddr) -> Router {
    let state = WebState {
        host: address.to_string().into(),
        origin: format!("http://{address}").into(),
        operation: Arc::new(Mutex::new(())),
    };
    Router::new()
        .route(
            "/",
            get(|| async { Html(include_str!("../web/index.html")) }),
        )
        .route(
            "/style.css",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/css; charset=utf-8")],
                    include_str!("../web/style.css"),
                )
            }),
        )
        .route(
            "/app.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("../web/app.js"),
                )
            }),
        )
        .route("/favicon.ico", get(|| async { StatusCode::NO_CONTENT }))
        .route(
            "/api/{operation}",
            post(process).layer(DefaultBodyLimit::disable()),
        )
        .layer(middleware::from_fn_with_state(state.clone(), local_only))
        .with_state(state)
}

async fn local_only(State(state): State<WebState>, request: Request, next: Next) -> Response {
    let mut response = if matches_header(request.headers(), header::HOST, &state.host)
        && (request.method() != Method::POST
            || matches_header(request.headers(), header::ORIGIN, &state.origin))
    {
        next.run(request).await
    } else {
        (
            StatusCode::FORBIDDEN,
            "Open keyvault at the loopback address shown in your terminal.",
        )
            .into_response()
    };
    response.headers_mut().extend([
        (header::CACHE_CONTROL, HeaderValue::from_static("no-store")),
        (header::CONTENT_SECURITY_POLICY, HeaderValue::from_static("default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'")),
        (header::REFERRER_POLICY, HeaderValue::from_static("same-origin")),
        (header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff")),
    ]);
    response
}

fn matches_header(headers: &HeaderMap, name: HeaderName, expected: &str) -> bool {
    let mut values = headers.get_all(name).iter();
    values.next().is_some_and(|value| value == expected) && values.next().is_none()
}

async fn process(
    State(state): State<WebState>,
    Path(operation): Path<String>,
    headers: HeaderMap,
    mut multipart: Multipart,
) -> Result<Response, WebError> {
    if operation != "encrypt" && operation != "decrypt" {
        return Err((StatusCode::NOT_FOUND, "Unknown operation."));
    }
    let permit = state.operation.try_lock_owned().map_err(|_| {
        (
            StatusCode::TOO_MANY_REQUESTS,
            "Another file is being processed. Try again when it finishes.",
        )
    })?;
    let passphrase = read_passphrase(field_named(&mut multipart, "passphrase").await?).await?;
    let mut field = field_named(&mut multipart, "file").await?;
    let folder = tempfile::Builder::new()
        .prefix("keyvault-web-")
        .permissions(Permissions::from_mode(0o700))
        .tempdir()
        .map_err(|_| TRANSFER_FAILED)?;
    let source = tempfile::NamedTempFile::new_in(folder.path()).map_err(|_| TRANSFER_FAILED)?;
    let mut upload = tokio::fs::File::from_std(source.reopen().map_err(|_| TRANSFER_FAILED)?);
    while let Some(chunk) = read_upload(field.chunk()).await? {
        upload
            .write_all(&chunk)
            .await
            .map_err(|_| TRANSFER_FAILED)?;
    }
    upload.flush().await.map_err(|_| TRANSFER_FAILED)?;
    drop(upload);
    drop(field);
    if read_upload(multipart.next_field()).await?.is_some() {
        return Err(INVALID_UPLOAD);
    }

    let (sender, receiver) = if headers
        .get(header::ACCEPT)
        .is_some_and(|value| value == ACTIVITY_MEDIA_TYPE)
    {
        let (sender, receiver) = mpsc::channel(16);
        (Some(sender), Some(receiver))
    } else {
        (None, None)
    };
    let worker = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        let target = folder.path().join("result");
        let mut total_bytes = 0;
        let mut last_record_log = Instant::now();
        let progress = |event| {
            let Some(sender) = &sender else { return };
            let line = match event {
                Progress::HeaderValidated => "header-validated\n".to_owned(),
                Progress::ParametersGenerated => "parameters-generated\n".to_owned(),
                Progress::DerivingKek => "deriving-kek\n".to_owned(),
                Progress::KekDerived => "kek-derived\n".to_owned(),
                Progress::DekGenerated => "dek-generated\n".to_owned(),
                Progress::DekWrapped => "dek-wrapped\n".to_owned(),
                Progress::DekUnwrapped => "dek-unwrapped\n".to_owned(),
                Progress::StreamStarted => "stream-started\n".to_owned(),
                Progress::Record {
                    number,
                    plaintext_len,
                    final_record,
                } => {
                    total_bytes += plaintext_len as u64;
                    if number > 4
                        && !final_record
                        && last_record_log.elapsed() < Duration::from_millis(150)
                    {
                        return;
                    }
                    last_record_log = Instant::now();
                    let kind = if final_record {
                        "final-record"
                    } else {
                        "record"
                    };
                    format!("{kind}\t{number}\t{plaintext_len}\t{total_bytes}\n")
                }
            };
            let _ = sender.blocking_send(line);
        };
        if operation == "encrypt" {
            encrypt_file_with_progress(source.path(), &target, || Ok(passphrase), progress)
        } else {
            decrypt_file_with_progress(source.path(), &target, || Ok(passphrase), progress)
        }
        .map_err(operation_error)?;
        let file = File::open(&target).map_err(|_| TRANSFER_FAILED)?;
        let size = file.metadata().map_err(|_| TRANSFER_FAILED)?.len();
        Ok((file, size))
    });

    if let Some(events) = receiver {
        let (writer, reader) = tokio::io::duplex(64 * 1024);
        tokio::spawn(write_activity(writer, events, worker));
        return Ok((
            [(header::CONTENT_TYPE, ACTIVITY_MEDIA_TYPE)],
            Body::from_stream(ReaderStream::new(reader)),
        )
            .into_response());
    }
    let (file, size) = worker.await.map_err(|_| TRANSFER_FAILED)??;

    let mut response = Body::from_stream(ReaderStream::with_capacity(
        tokio::fs::File::from_std(file),
        64 * 1024,
    ))
    .into_response();
    response.headers_mut().extend([
        (
            header::CONTENT_TYPE,
            HeaderValue::from_static("application/octet-stream"),
        ),
        (
            header::CONTENT_DISPOSITION,
            HeaderValue::from_static("attachment"),
        ),
        (header::CONTENT_LENGTH, HeaderValue::from(size)),
    ]);
    Ok(response)
}

async fn write_activity(
    mut output: DuplexStream,
    mut events: mpsc::Receiver<String>,
    worker: JoinHandle<Transfer>,
) -> io::Result<()> {
    while let Some(line) = events.recv().await {
        tokio::time::timeout(Duration::from_secs(30), output.write_all(line.as_bytes()))
            .await
            .map_err(|_| io::Error::from(io::ErrorKind::TimedOut))??;
    }
    match worker.await.unwrap_or(Err(TRANSFER_FAILED)) {
        Ok((file, size)) => {
            output
                .write_all(format!("ready\t{size}\n").as_bytes())
                .await?;
            tokio::io::copy(&mut tokio::fs::File::from_std(file), &mut output).await?;
        }
        Err((_, message)) => {
            output
                .write_all(format!("error\t{message}\n").as_bytes())
                .await?
        }
    }
    Ok(())
}

async fn field_named<'a>(upload: &'a mut Multipart, name: &str) -> Result<Field<'a>, WebError> {
    read_upload(upload.next_field())
        .await?
        .filter(|field| field.name() == Some(name))
        .ok_or(INVALID_UPLOAD)
}

async fn read_passphrase(mut field: Field<'_>) -> Result<Zeroizing<String>, WebError> {
    let mut bytes = Zeroizing::new(Vec::with_capacity(PASSPHRASE_LIMIT));
    while let Some(chunk) = read_upload(field.chunk()).await? {
        if chunk.len() > PASSPHRASE_LIMIT - bytes.len() {
            return Err((
                StatusCode::BAD_REQUEST,
                "Use a passphrase of at most 1,024 UTF-8 bytes.",
            ));
        }
        bytes.extend_from_slice(&chunk);
    }
    if bytes.is_empty() {
        return Err((StatusCode::BAD_REQUEST, "Enter a passphrase."));
    }
    let text = std::str::from_utf8(&bytes).map_err(|_| INVALID_UPLOAD)?;
    Ok(Zeroizing::new(text.to_owned()))
}

async fn read_upload<T>(
    part: impl Future<Output = Result<T, MultipartError>>,
) -> Result<T, WebError> {
    tokio::time::timeout(Duration::from_secs(30), part)
        .await
        .map_err(|_| {
            (
                StatusCode::REQUEST_TIMEOUT,
                "The upload stalled. Select the file and try again.",
            )
        })?
        .map_err(|_| INVALID_UPLOAD)
}

fn operation_error(error: Error) -> WebError {
    match error {
        Error::Authentication => (
            StatusCode::UNPROCESSABLE_ENTITY,
            "The passphrase is incorrect or the encrypted file was changed.",
        ),
        Error::InvalidHeader(_)
        | Error::UnsupportedVersion(_)
        | Error::UnsupportedAlgorithm(_)
        | Error::KdfParameters
        | Error::MissingFinalRecord => (
            StatusCode::UNPROCESSABLE_ENTITY,
            "Choose a complete encrypted keyvault file in a supported format.",
        ),
        _ => TRANSFER_FAILED,
    }
}

#[cfg(test)]
mod tests {
    use axum::body::to_bytes;
    use tokio::io::AsyncReadExt;
    use tower::ServiceExt;

    use super::*;

    const HOST: &str = "127.0.0.1:8123";
    const ORIGIN: &str = "http://127.0.0.1:8123";

    fn upload(path: &str, passphrase: &str, data: &[u8]) -> Request {
        let mut body = format!(
            "--test\r\nContent-Disposition: form-data; name=\"passphrase\"\r\n\r\n{passphrase}\r\n"
        )
        .into_bytes();
        body.extend_from_slice(
            b"--test\r\nContent-Disposition: form-data; name=\"file\"; filename=\"input\"\r\n\r\n",
        );
        body.extend_from_slice(data);
        body.extend_from_slice(b"\r\n--test--\r\n");
        Request::post(path)
            .header(header::HOST, HOST)
            .header(header::ORIGIN, ORIGIN)
            .header(header::CONTENT_TYPE, "multipart/form-data; boundary=test")
            .body(Body::from(body))
            .unwrap()
    }

    #[test]
    fn enforces_loopback_host_and_same_origin() {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(async {
                let app = router(HOST.parse().unwrap());
                let mut wrong_host = upload("/api/encrypt", "test passphrase", b"test");
                wrong_host
                    .headers_mut()
                    .insert(header::HOST, HeaderValue::from_static("example.test:8123"));
                let mut wrong_origin = upload("/api/encrypt", "test passphrase", b"test");
                wrong_origin.headers_mut().insert(
                    header::ORIGIN,
                    HeaderValue::from_static("http://example.test"),
                );
                let mut missing_origin = upload("/api/encrypt", "test passphrase", b"test");
                missing_origin.headers_mut().remove(header::ORIGIN);
                for request in [wrong_host, wrong_origin, missing_origin] {
                    let response = app.clone().oneshot(request).await.unwrap();
                    assert_eq!(response.status(), StatusCode::FORBIDDEN);
                    assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
                }
            });
    }

    #[test]
    fn streams_large_uploads_and_downloads_only_authenticated_files() {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(async {
                let app = router(HOST.parse().unwrap());
                let original = vec![0xA3; 2 * 1024 * 1024 + 37];
                let passphrase = "test passphrase 雪";
                let encrypt = upload("/api/encrypt", passphrase, &original);
                let response = app.clone().oneshot(encrypt).await.unwrap();
                assert_eq!(response.status(), StatusCode::OK);
                assert_eq!(
                    response.headers()[header::CONTENT_DISPOSITION],
                    "attachment"
                );
                let encrypted = to_bytes(response.into_body(), 3 * 1024 * 1024)
                    .await
                    .unwrap();
                assert!(encrypted.starts_with(b"KEYVAULT"));

                let incorrect = upload("/api/decrypt", "incorrect passphrase", &encrypted);
                let response = app.clone().oneshot(incorrect).await.unwrap();
                assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);
                assert!(!response.headers().contains_key(header::CONTENT_DISPOSITION));

                let decrypt = upload("/api/decrypt", passphrase, &encrypted);
                let response = app.oneshot(decrypt).await.unwrap();
                assert_eq!(response.status(), StatusCode::OK);
                let recovered = to_bytes(response.into_body(), 3 * 1024 * 1024)
                    .await
                    .unwrap();
                assert_eq!(&recovered[..], original);
            });
    }

    #[test]
    fn activity_precedes_the_worker_result() {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(async {
                let (sender, events) = mpsc::channel(1);
                let (finish, wait) = tokio::sync::oneshot::channel::<()>();
                let worker = tokio::task::spawn_blocking(move || {
                    sender.blocking_send("deriving-kek\n".to_owned()).unwrap();
                    wait.blocking_recv().unwrap();
                    Err(TRANSFER_FAILED)
                });
                let (writer, mut reader) = tokio::io::duplex(128);
                let transfer = tokio::spawn(write_activity(writer, events, worker));

                let mut stage = [0; b"deriving-kek\n".len()];
                tokio::time::timeout(Duration::from_secs(5), reader.read_exact(&mut stage))
                    .await
                    .unwrap()
                    .unwrap();
                assert_eq!(&stage, b"deriving-kek\n");
                finish.send(()).unwrap();
                let mut terminal = String::new();
                reader.read_to_string(&mut terminal).await.unwrap();
                assert!(terminal.starts_with("error\t"));
                transfer.await.unwrap().unwrap();
            });
    }

    #[test]
    fn activity_reports_exact_records_and_transfers_only_finalized_output() {
        fn split_output(body: &[u8]) -> (&str, &[u8]) {
            let mut lines = body.split_inclusive(|byte| *byte == b'\n');
            let mut offset = 0;
            for line in &mut lines {
                offset += line.len();
                if let Some(size) = line.strip_prefix(b"ready\t") {
                    let expected: usize = std::str::from_utf8(size)
                        .unwrap()
                        .trim_end()
                        .parse()
                        .unwrap();
                    let output = &body[offset..];
                    assert_eq!(output.len(), expected);
                    return (std::str::from_utf8(&body[..offset]).unwrap(), output);
                }
            }
            panic!("expected a finalized output frame");
        }

        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(async {
                let app = router(HOST.parse().unwrap());
                let mut original = b"private-test-content-marker".repeat(4);
                original.resize(65_536, 0xA3);
                let secret = "private-test-passphrase-marker";
                let request = |operation, passphrase, data| {
                    let mut request = upload(operation, passphrase, data);
                    request.headers_mut().insert(
                        header::ACCEPT,
                        HeaderValue::from_static(ACTIVITY_MEDIA_TYPE),
                    );
                    request
                };

                let response = app
                    .clone()
                    .oneshot(request("/api/encrypt", secret, &original))
                    .await
                    .unwrap();
                assert_eq!(
                    response.headers()[header::CONTENT_TYPE],
                    ACTIVITY_MEDIA_TYPE
                );
                let wire = to_bytes(response.into_body(), 128 * 1024).await.unwrap();
                let (log, encrypted) = split_output(&wire);
                assert!(log.starts_with(concat!(
                    "parameters-generated\nderiving-kek\nkek-derived\n",
                    "dek-generated\ndek-wrapped\nstream-started\n",
                )));
                assert!(
                    log.contains("record\t1\t65536\t65536\nfinal-record\t2\t0\t65536\nready\t")
                );
                assert!(!log.contains(secret));
                assert!(!log.contains("private-test-content-marker"));

                let response = app
                    .clone()
                    .oneshot(request("/api/decrypt", "wrong", encrypted))
                    .await
                    .unwrap();
                let failure = to_bytes(response.into_body(), 4096).await.unwrap();
                let log = std::str::from_utf8(&failure).unwrap();
                assert!(log.starts_with("header-validated\nderiving-kek\nkek-derived\nerror\t"));
                assert_eq!(log.lines().count(), 4);
                assert!(log.contains("passphrase is incorrect"));

                let mut corrupted = encrypted.to_vec();
                *corrupted.last_mut().unwrap() ^= 1;
                let response = app
                    .clone()
                    .oneshot(request("/api/decrypt", secret, &corrupted))
                    .await
                    .unwrap();
                let failure = to_bytes(response.into_body(), 4096).await.unwrap();
                let log = std::str::from_utf8(&failure).unwrap();
                assert!(log.contains("record\t1\t65536\t65536\nerror\t"));
                assert!(!log.contains("final-record\t"));
                assert!(!log.contains("ready\t"));

                let response = app
                    .oneshot(request("/api/decrypt", secret, encrypted))
                    .await
                    .unwrap();
                let wire = to_bytes(response.into_body(), 128 * 1024).await.unwrap();
                let (log, recovered) = split_output(&wire);
                assert!(log.contains(concat!(
                    "dek-unwrapped\nstream-started\nrecord\t1\t65536\t65536\n",
                    "final-record\t2\t0\t65536\nready\t",
                )));
                assert_eq!(recovered, original);
            });
    }
}
