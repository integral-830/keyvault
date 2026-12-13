# keyvault

`keyvault` encrypts and decrypts individual files through a Rust CLI and a local browser interface. Its encryption engine reads files as bytes and uses a fixed 64 KiB streaming buffer, with room for one authentication tag. The input file stays in place.

## Install

Use the current stable Rust toolchain on Unix. The CLI was verified on macOS. Building from source may require downloading dependencies. The installed binary runs offline.

```sh
rustup update stable
cargo install --path . --locked
keyvault --version
```

`cargo build --release --locked` also builds the executable at `target/release/keyvault`.

## Usage

```sh
keyvault encrypt document.pdf -o document.pdf.enc
keyvault decrypt document.pdf.enc -o recovered.pdf
keyvault --help
keyvault --version
```

Use a terminal to enter the passphrase. Encryption asks for confirmation. Empty passphrases are rejected. Passphrase entry is hidden and takes place through the controlling terminal. The input must be a regular file, and a symbolic link as the last input path component is rejected. The output must be a new path in an existing directory.

The command exits with status `0` on success, `1` on an operation failure, and `2` on an argument error. Decryption reports invalid headers and incomplete records. An incorrect passphrase or a failed tag check produces an authentication error. Decryption publishes the output after the final record and the entire stream have authenticated.

## Browser interface

```sh
keyvault web
# or run from the repository
cargo run --release -- web
```

Open the `http://127.0.0.1:…/` address printed in the terminal. Choose **Encrypt** or **Decrypt**, select a file, and enter its passphrase. Select **Download** when the result is ready. The browser and CLI use the same `.enc` format. Press Ctrl-C in the terminal to stop the Axum server after any active operation finishes.

The server listens on a loopback port chosen at launch. All frontend assets are embedded in the executable. Files and passphrases travel only between your browser and the local server. The server processes one file at a time. The browser buffers the download before offering it for saving, so use the CLI when the browser cannot hold the result. Browser passphrases are limited to 1,024 UTF-8 bytes.

The **Live activity** panel follows the operation as it runs. It shows Argon2id key derivation, DEK generation and wrapping or authenticated unwrapping, chunk and byte totals, and the final authentication record. Large files display sampled chunk entries with cumulative totals. The result becomes available for download after file processing and transfer complete.

## Encryption design

Each encryption operation generates a 16-byte salt, a 32-byte data encryption key (DEK), a 12-byte wrapping nonce and a 7-byte STREAM nonce prefix using the operating system random number generator. Argon2id v1.3 derives the 32-byte key encryption key (KEK) from the passphrase and salt. The KEK wraps the DEK with AES-256-GCM. The DEK encrypts the file with AES-256-GCM through RustCrypto STREAM `StreamBE32`. [OS randomness](https://docs.rs/getrandom/0.4.4/getrandom/) [AES-GCM](https://docs.rs/aes-gcm/0.11.1/aes_gcm/) [RustCrypto STREAM](https://docs.rs/aead-stream/0.6.0/aead_stream/)

The default KDF uses 65,536 KiB of memory, three passes and four lanes, matching RFC 9106’s recommendation for memory-constrained environments. Decryption accepts 65,536–131,072 KiB, three to six passes and one to four lanes. It validates these bounds before prompting or allocating the KDF working memory. [RFC 9106](https://www.rfc-editor.org/rfc/rfc9106.html#section-4) [Argon2 parameter documentation](https://docs.rs/argon2/0.6.0/argon2/struct.Params.html)

## File format version 1

The header is exactly 109 bytes. All integers are unsigned and big-endian. Byte offsets are zero-based.

| Offset | Bytes | Field |
| ---: | ---: | --- |
| 0 | 8 | ASCII `KEYVAULT` |
| 8 | 1 | Format version `0x01` |
| 9 | 1 | Algorithm suite `0x01` for Argon2id v1.3, AES-256-GCM key wrapping and AES-256-GCM STREAM BE32 |
| 10 | 4 | Argon2id memory cost in KiB |
| 14 | 4 | Argon2id pass count |
| 18 | 4 | Argon2id lane count |
| 22 | 16 | Argon2id salt |
| 38 | 12 | AES-GCM wrapping nonce |
| 50 | 7 | STREAM nonce prefix |
| 57 | 4 | Plaintext chunk size, exactly `65536` |
| 61 | 32 | DEK ciphertext |
| 93 | 16 | DEK authentication tag |
| 109 | Variable | STREAM ciphertext records |

Key wrapping uses the first 61 bytes as associated data. Each STREAM record uses the entire 109-byte header as associated data.

Records are concatenated as ciphertext followed by a 16-byte tag. Each nonfinal record holds exactly 65,536 bytes of plaintext and occupies 65,552 bytes. Exactly one final record holds 0–65,535 bytes of plaintext and occupies 16–65,551 bytes. A file whose length is an exact multiple of the chunk size, including an empty file, ends with a tag-only final record.

`StreamBE32` forms each AES-GCM nonce from the 7-byte prefix, a zero-based 4-byte big-endian record counter and a one-byte final flag (`0x00` for a nonfinal record and `0x01` for the final record). Counter `0xffffffff` is reserved for the final record if the stream reaches it. The format can represent up to `2^48 - 1` plaintext bytes, subject to filesystem limits. The short record at EOF must verify as final at its expected position. Reordering, duplication, omission, truncation and appended bytes cause validation to fail. [RustCrypto `StreamBE32` source](https://docs.rs/aead-stream/0.6.0/src/aead_stream/lib.rs.html#369-453)

## Security and recovery

Keep a strong, unique passphrase and a backup you can restore. The exact passphrase is the only recovery credential. Filesystem assumptions and recovery limits are documented in [SECURITY.md](SECURITY.md).

## Verify the build

```sh
cargo fmt --all -- --check
cargo clippy --all-targets --all-features -- -D warnings
cargo test --all
cargo build --release
```
