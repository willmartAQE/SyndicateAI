//! Entry point del sidecar `syndicate-core`.

fn main() {
    // `--version` per diagnostica rapida da parte dell'host.
    if std::env::args().any(|a| a == "--version") {
        println!("syndicate-core {}", env!("CARGO_PKG_VERSION"));
        return;
    }

    if let Err(e) = syndicate_core::run_stdio() {
        eprintln!("syndicate-core: fatal: {e}");
        std::process::exit(1);
    }
}
