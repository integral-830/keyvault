use std::fs;
use std::process::{Command, Output};

fn cli() -> Command {
    Command::new(env!("CARGO_BIN_EXE_keyvault"))
}

fn stdout(output: &Output) -> String {
    String::from_utf8_lossy(&output.stdout).into_owned()
}

fn stderr(output: &Output) -> String {
    String::from_utf8_lossy(&output.stderr).into_owned()
}

#[test]
fn help_and_version_succeed() {
    let help = cli().arg("--help").output().unwrap();
    assert!(help.status.success());
    assert!(stdout(&help).contains("encrypt"));
    assert!(stdout(&help).contains("decrypt"));
    assert!(help.stderr.is_empty());

    let version = cli().arg("--version").output().unwrap();
    assert!(version.status.success());
    assert_eq!(
        stdout(&version).trim(),
        concat!("keyvault ", env!("CARGO_PKG_VERSION"))
    );
}

#[test]
fn argument_errors_exit_with_status_two() {
    for args in [
        &["encrypt", "input"][..],
        &[
            "decrypt",
            "input",
            "--output",
            "output",
            "--passphrase",
            "value",
        ],
    ] {
        let output = cli().args(args).output().unwrap();
        assert_eq!(output.status.code(), Some(2));
        assert!(stderr(&output).contains("Usage:"));
    }
}

#[test]
fn preflight_errors_exit_without_prompting() {
    let dir = tempfile::tempdir().unwrap();
    let input = dir.path().join("input");
    let output = dir.path().join("output");
    fs::write(&input, b"incomplete container").unwrap();

    let invalid = cli()
        .arg("decrypt")
        .arg(&input)
        .arg("-o")
        .arg(&output)
        .output()
        .unwrap();
    assert_eq!(invalid.status.code(), Some(1));
    assert!(stderr(&invalid).contains("truncated header"));
    assert!(!output.exists());

    fs::write(&output, b"existing").unwrap();
    let exists = cli()
        .arg("encrypt")
        .arg(&input)
        .arg("-o")
        .arg(&output)
        .output()
        .unwrap();
    assert_eq!(exists.status.code(), Some(1));
    assert!(stderr(&exists).contains("output path already exists"));
    assert_eq!(fs::read(&output).unwrap(), b"existing");
}
