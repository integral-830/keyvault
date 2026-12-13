# Security model

## Threats covered

An attacker who obtains an encrypted file can read the public header and determine the plaintext length. File content confidentiality depends on the passphrase, the OS random number generator and the cryptographic dependencies. Argon2id raises the cost of offline guesses. A weak passphrase remains vulnerable to guessing. Someone who knows the passphrase can decrypt or replace the container.

Every file uses a fresh random DEK. The KEK is used solely for one AES-GCM key wrap per encryption. A random per-file salt separates KEK derivations, and each wrap also uses an independently generated nonce. The DEK is used solely for the file's STREAM records. The library advances a unique counter for each record under that DEK and authenticates its final status. Header metadata is authenticated by the key wrap and the complete header is authenticated by every data record. [Argon2id specification](https://www.rfc-editor.org/rfc/rfc9106.html) [RustCrypto STREAM](https://docs.rs/aead-stream/0.6.0/aead_stream/)

## Filesystem assumptions

- Use a trusted local filesystem with POSIX permissions. The destination directory and its ancestors must be protected against untrusted modification. In particular, the temporary file is published by pathname, so another process with write access to its directory can interfere with publication. Verify that inherited ACLs and filesystem policy restrict access to the destination and its temporary files. [Tempfile security](https://docs.rs/tempfile/3.27.0/tempfile/struct.NamedTempFile.html#security) [Apple file system permissions](https://developer.apple.com/library/archive/documentation/FileManagement/Conceptual/FileSystemProgrammingGuide/FileSystemDetails/FileSystemDetails.html)
- Temporary files are created beside the output with owner-only POSIX mode bits (`0600` or stricter). Decryption writes authenticated records to the temporary file and publishes the requested path after the final record authenticates and the file is synced. Publication fails if the target path already exists, including if another process creates it after the preliminary check. The sync covers the file, so a system crash can lose the new directory entry. Publication can use a hard link on supported filesystems, which can leave a second name for the complete file if interrupted. [Tempfile permissions](https://docs.rs/tempfile/3.27.0/tempfile/struct.Builder.html#method.permissions) [No-clobber publication](https://docs.rs/tempfile/3.27.0/tempfile/struct.NamedTempFile.html#method.persist_noclobber)
- On normal errors the program attempts to unlink the temporary file. Forced termination or host failure can leave a `.keyvault-*` file containing some or all of the plaintext during decryption. Unlinking leaves blocks, snapshots, swap and backups outside the program's control.
- Keep the input stable while it is being read. The CLI preserves the existing input and writes a separate output. Encryption leaves the original plaintext on disk. Permissions, timestamps, extended attributes and other source metadata are outside the container format.

## Browser interface

`keyvault web` serves the bundled interface and accepts file operations over HTTP on `127.0.0.1` at a port chosen at launch. It checks the request host and requires the matching origin for uploads. Use the printed URL directly in a trusted browser on the same machine. Browser extensions, local programs, and capture or inspection tools can access data in the browser or loopback connection. [Origin header](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Origin)

The browser sends the passphrase in the upload body. The interface clears the password fields on submission and keeps the result in a temporary browser download object until the user starts another operation or leaves the page. Keyvault uses a private staging directory on the host for the uploaded file and completed result. The staging directory is removed on normal completion and on handled errors. Forced termination can leave `keyvault-web-*` files containing plaintext in the system temporary directory.

## Process and recovery limits

The program wipes application-owned passphrases, raw keys, KDF work memory and streaming buffers where practical. RustCrypto's zeroization features clear supported cipher state. Terminal input, compiler moves, registers, library internals, operating system caches, swap and crash dumps can retain copies. Run on a trusted host and terminal. Host compromise, privileged inspection, a keylogger and forced termination fall outside this protection. [Zeroize guarantees](https://docs.rs/zeroize/1.9.2/zeroize/#what-guarantees-does-this-crate-provide)

An attacker can delete the file, replace it with another valid container, or restore an older copy. File identity and freshness are outside the format's guarantees. Keep independent backups and retain the passphrase in a secure place. Losing the passphrase makes recovery infeasible, and a damaged header or ciphertext can make recovery impossible even with the correct passphrase.
