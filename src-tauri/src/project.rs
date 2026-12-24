// Importing a ZIP and listing the files of a project folder.
use std::path::{Path, PathBuf};
use std::process::Command;

// (project folder, files that can be edited, main file)
pub type Project = (String, Vec<String>, Option<String>);

const EDITABLE: [&str; 8] = ["tex", "bib", "sty", "cls", "bst", "txt", "md", "csv"];

// A new folder beside the ZIP, so nothing that already exists is overwritten
fn new_folder(zip: &Path) -> Result<PathBuf, String> {
    let parent = zip.parent().ok_or("The ZIP has no parent folder")?;
    let stem = zip.file_stem().ok_or("The ZIP has no name")?.to_string_lossy().into_owned();
    for number in 1..100 {
        let name = if number == 1 { stem.clone() } else { format!("{stem} ({number})") };
        let folder = parent.join(name);
        if !folder.exists() {
            std::fs::create_dir(&folder).map_err(|e| format!("Could not create a folder: {e}"))?;
            return Ok(folder);
        }
    }
    Err("There are too many copies of this project already.".into())
}

// Windows and macOS include a "tar" that can unpack ZIP files
fn tar_program() -> PathBuf {
    if cfg!(windows) {
        if let Some(root) = std::env::var_os("SystemRoot") {
            return PathBuf::from(root).join("System32").join("tar.exe");
        }
    }
    PathBuf::from("tar")
}

pub fn import_zip(zip: &Path) -> Result<PathBuf, String> {
    let folder = new_folder(zip)?;
    let mut command = Command::new(tar_program());
    command.arg("-xf").arg(zip).arg("-C").arg(&folder);

    // Stop a black console window from flashing on Windows
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }

    let problem = match command.output() {
        Ok(output) if output.status.success() => None,
        Ok(output) => Some(String::from_utf8_lossy(&output.stderr).into_owned()),
        Err(e) => Some(e.to_string()),
    };
    if let Some(problem) = problem {
        let _ = std::fs::remove_dir_all(&folder); // only the folder made above
        return Err(format!(
            "Could not unpack the ZIP. Extract it yourself, then use File > Open folder.\n{problem}"
        ));
    }
    Ok(unwrap_single_folder(folder))
}

// Many ZIPs hold everything inside one folder
fn unwrap_single_folder(folder: PathBuf) -> PathBuf {
    let entries: Vec<_> = match std::fs::read_dir(&folder) {
        Ok(read) => read.flatten().filter(|e| !skipped(&e.file_name().to_string_lossy())).collect(),
        Err(_) => return folder,
    };
    match entries.as_slice() {
        [only] if only.file_type().map(|t| t.is_dir()).unwrap_or(false) => only.path(),
        _ => folder,
    }
}

fn skipped(name: &str) -> bool {
    name.starts_with('.') || name == "__MACOSX" || name == "node_modules"
}

fn collect(folder: &Path, prefix: &str, depth: usize, files: &mut Vec<String>) {
    let Ok(read) = std::fs::read_dir(folder) else { return };
    for entry in read.flatten() {
        if files.len() >= 500 {
            return;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        let Ok(kind) = entry.file_type() else { continue };
        if skipped(&name) {
            continue;
        }
        let relative = format!("{prefix}{name}");
        if kind.is_dir() && depth < 6 {
            collect(&entry.path(), &format!("{relative}/"), depth + 1, files);
        } else if kind.is_file() {
            let extension = Path::new(&name).extension().map(|e| e.to_string_lossy().to_lowercase());
            if extension.is_some_and(|e| EDITABLE.contains(&e.as_str())) {
                files.push(relative);
            }
        }
    }
}

// The main file is the one that starts the document
fn find_main(root: &Path, files: &[String]) -> Option<String> {
    let score = |file: &String| {
        let bytes = std::fs::read(root.join(file)).unwrap_or_default();
        let text = String::from_utf8_lossy(&bytes);
        let code: Vec<&str> = text.lines().filter(|l| !l.trim_start().starts_with('%')).collect();
        let class = code.iter().find(|l| l.contains("\\documentclass"));
        // chapters that can also be compiled alone are not the main file
        let part = class.is_some_and(|l| l.contains("{subfiles}") || l.contains("{standalone}"));
        let begins = code.iter().any(|l| l.contains("\\begin{document}"));
        let name = file.rsplit('/').next().unwrap_or(file).to_lowercase();
        let usual = name == "main.tex" || name == "thesis.tex";
        let depth = file.matches('/').count();
        (class.is_some() && !part, begins, usual, usize::MAX - depth)
    };
    files
        .iter()
        .filter(|f| f.to_lowercase().ends_with(".tex"))
        .rev() // on a tie, the first name alphabetically wins
        .max_by_key(|f| score(f))
        .cloned()
}

pub fn describe(root: &Path) -> Project {
    let mut files = Vec::new();
    collect(root, "", 0, &mut files);
    // files at the top first, then each folder
    files.sort_by_key(|f| (f.contains('/'), f.to_lowercase()));
    let main = find_main(root, &files);
    (root.to_string_lossy().into_owned(), files, main)
}
