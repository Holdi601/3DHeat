//! What the session server would share of a car file or a figure pack for some of its bodies, written out for
//! `src/session/packPieces.real.test.ts`: a file per body and the index, at their places under `<out>`.
//! Prints the pack's list (`share::pack_listing`) as the host's panel gets it.
//!
//!   share_pieces <levels folder> <path under it> <out> <ids file, one a line>

use heat3d_session::share;
use std::path::Path;

fn main() {
    let a: Vec<String> = std::env::args().skip(1).collect();
    let [root, rel, out, ids] = a.as_slice() else {
        eprintln!("usage: share_pieces <levels folder> <path under it> <out> <ids file>");
        std::process::exit(2);
    };
    let out = Path::new(out);
    let ids: Vec<String> = std::fs::read_to_string(ids).expect("ids").lines().map(str::to_string).filter(|l| !l.is_empty()).collect();
    println!("{}", share::pack_listing(Path::new(root), rel).expect("list"));
    let parts = out.join(".parts");
    let (files, _, found) = share::files_of_units(&share::Blocklist::default(), Path::new(root), rel, Some(&ids), &parts).expect("pieces");
    eprintln!("{} of {} asked for", found.len(), ids.len());
    for (name, disk) in files {
        let to = out.join(&name);
        std::fs::create_dir_all(to.parent().unwrap()).unwrap();
        std::fs::copy(disk, to).unwrap();
    }
    let _ = std::fs::remove_dir_all(parts);
}
