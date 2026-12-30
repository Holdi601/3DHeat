// `println!` and `eprintln!` that never panic, for the crates the app and the servers are made of: the standard ones
// panic when what reads the output is gone (a closed terminal, a launcher that ended), and that ended the viewport's
// and the session server's threads (reports of 2026-12-12: "failed printing to stderr: The pipe is being closed").
// A line nobody can read any more is dropped. Taken in at a crate's root, before its other modules:
//   #[path = "../../say.rs"]
//   #[macro_use]
//   mod say;

#[allow(unused_macros)]
macro_rules! println {
    ($($t:tt)*) => {{
        let _ = std::io::Write::write_fmt(&mut std::io::stdout(), format_args!("{}\n", format_args!($($t)*)));
    }};
}

#[allow(unused_macros)]
macro_rules! eprintln {
    ($($t:tt)*) => {{
        let _ = std::io::Write::write_fmt(&mut std::io::stderr(), format_args!("{}\n", format_args!($($t)*)));
    }};
}
