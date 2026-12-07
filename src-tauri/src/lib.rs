use std::path::PathBuf;
use std::process::Command;
use tauri::ipc::Response;

#[tauri::command]
fn open_file(path: String) -> Result<String, String> {
    std::fs::read_to_string(&path).map_err(|e| format!("Could not open file: {e}"))
}

#[tauri::command]
fn save_file(path: String, content: String) -> Result<(), String> {
    std::fs::write(&path, content).map_err(|e| format!("Could not save file: {e}"))
}

fn run_tectonic(path: String) -> Result<Vec<u8>, String> {
    let tex = PathBuf::from(&path);
    let folder = tex.parent().ok_or("The file has no parent folder")?;

    let mut command = Command::new("tectonic");
    command.arg(&tex).current_dir(folder);

    // Stop a black console window from flashing on Windows
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }

    let output = command
        .output()
        .map_err(|e| format!("Could not start Tectonic. Is it on your Path? ({e})"))?;

    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).into_owned());
    }

    std::fs::read(tex.with_extension("pdf")).map_err(|e| format!("Could not read the PDF: {e}"))
}

#[tauri::command]
async fn compile_tex(path: String) -> Result<Response, String> {
    // Run in the background so the window stays responsive
    let pdf = tauri::async_runtime::spawn_blocking(move || run_tectonic(path))
        .await
        .map_err(|e| e.to_string())??;
    Ok(Response::new(pdf))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![open_file, save_file, compile_tex])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
