mod project;

use std::path::{Path, PathBuf};
use std::process::Command;
use tauri::ipc::Response;
use tauri::Manager;

#[tauri::command]
fn open_file(path: String) -> Result<String, String> {
    std::fs::read_to_string(&path).map_err(|e| format!("Could not open file: {e}"))
}

#[tauri::command]
fn save_file(path: String, content: String) -> Result<(), String> {
    std::fs::write(&path, content).map_err(|e| format!("Could not save file: {e}"))
}

// The installer puts Tectonic next to the app. Fall back to the Path if it is not there.
fn tectonic_program() -> PathBuf {
    let name = if cfg!(windows) { "tectonic.exe" } else { "tectonic" };
    std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|folder| folder.join(name)))
        .filter(|bundled| bundled.is_file())
        .unwrap_or_else(|| PathBuf::from(name))
}

fn copy_missing(from: &Path, to: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(to)?;
    for entry in std::fs::read_dir(from)? {
        let entry = entry?;
        let target = to.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_missing(&entry.path(), &target)?;
        } else if !target.exists() {
            std::fs::copy(entry.path(), target)?;
        }
    }
    Ok(())
}

// Copies the packages shipped with the installer into a folder the user can write to.
// Runs once per app version.
fn prepare_cache(app: &tauri::AppHandle) -> Option<PathBuf> {
    let cache = app.path().app_cache_dir().ok()?.join("tex-cache");
    let marker = cache.join(format!("ready-{}", app.package_info().version));
    let shipped = app.path().resource_dir().ok()?.join("tex-cache");
    if !marker.exists() && shipped.is_dir() && copy_missing(&shipped, &cache).is_ok() {
        let _ = std::fs::write(&marker, "");
    }
    Some(cache)
}

fn tectonic(
    tex: &Path,
    cache: Option<&Path>,
    offline: bool,
    synctex: bool,
) -> Result<std::process::Output, String> {
    let folder = tex.parent().ok_or("The file has no parent folder")?;
    let mut command = Command::new(tectonic_program());
    if offline {
        command.arg("--only-cached");
    }
    if synctex {
        // lets a click on the PDF find its place in the source
        command.arg("--synctex");
    }
    command.arg(tex).current_dir(folder);
    if let Some(cache) = cache {
        command.env("TECTONIC_CACHE_DIR", cache);
    }

    // Stop a black console window from flashing on Windows
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }

    command
        .output()
        .map_err(|e| format!("Could not start the LaTeX compiler. Try reinstalling the app. ({e})"))
}

fn run_tectonic(path: String, cache: Option<PathBuf>) -> Result<Vec<u8>, String> {
    let tex = PathBuf::from(&path);

    // Try with the packages already on this computer, so it works without internet
    let mut synctex = true;
    let mut output = tectonic(&tex, cache.as_deref(), true, synctex)?;
    if !output.status.success() {
        // An older compiler may not know --synctex. Compile without it then.
        let log = String::from_utf8_lossy(&output.stderr);
        if log.contains("--synctex") && (log.contains("unexpected argument") || log.contains("wasn't expected") || log.contains("unrecognized")) {
            synctex = false;
            output = tectonic(&tex, cache.as_deref(), true, synctex)?;
        }
    }
    if !output.status.success() {
        let log = String::from_utf8_lossy(&output.stderr);
        // A plain mistake in the document is reported at once. Anything else may be
        // a missing package, so try again and let the compiler download it.
        let document_error = log.contains("halted on potentially-recoverable error")
            && !log.contains("not found");
        if !document_error {
            output = tectonic(&tex, cache.as_deref(), false, synctex)?;
        }
    }

    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).into_owned());
    }

    std::fs::read(tex.with_extension("pdf")).map_err(|e| format!("Could not read the PDF: {e}"))
}

#[tauri::command]
async fn compile_tex(app: tauri::AppHandle, path: String) -> Result<Response, String> {
    // Run in the background so the window stays responsive
    let pdf = tauri::async_runtime::spawn_blocking(move || {
        let cache = prepare_cache(&app);
        run_tectonic(path, cache)
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(Response::new(pdf))
}

// The data that links the PDF to the source, if the compiler wrote it
#[tauri::command]
fn read_synctex(path: String) -> Result<Response, String> {
    let tex = PathBuf::from(path);
    for extension in ["synctex.gz", "synctex"] {
        if let Ok(bytes) = std::fs::read(tex.with_extension(extension)) {
            return Ok(Response::new(bytes));
        }
    }
    Err("No position data".into())
}

#[tauri::command]
fn copy_pdf(from: String, to: String) -> Result<(), String> {
    let (from, to) = (PathBuf::from(from), PathBuf::from(to));
    // copying a file onto itself would empty it
    if let (Ok(a), Ok(b)) = (from.canonicalize(), to.canonicalize()) {
        if a == b {
            return Ok(());
        }
    }
    std::fs::copy(&from, &to)
        .map(|_| ())
        .map_err(|e| format!("Could not save the PDF: {e}"))
}

#[tauri::command]
async fn import_zip(path: String) -> Result<project::Project, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = project::import_zip(Path::new(&path))?;
        Ok(project::describe(&root))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn add_files(root: String, paths: Vec<String>) -> Result<(project::Project, Vec<String>), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = PathBuf::from(root);
        let added = project::add_files(&root, &paths)?;
        Ok((project::describe(&root), added))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn create_file(root: String, file: String, content: String) -> Result<project::Project, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = PathBuf::from(root);
        project::create_file(&root, &file, &content)?;
        Ok(project::describe(&root))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn open_folder(path: String) -> Result<project::Project, String> {
    tauri::async_runtime::spawn_blocking(move || project::describe(Path::new(&path)))
        .await
        .map_err(|e| e.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            open_file,
            save_file,
            compile_tex,
            import_zip,
            open_folder,
            copy_pdf,
            read_synctex,
            add_files,
            create_file
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
