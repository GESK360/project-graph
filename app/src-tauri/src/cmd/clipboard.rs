use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use tauri::State;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StageClipboardAttachment {
    pub id: String,
    pub mime_type: String,
    pub base64_data: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StageClipboardPayload {
    pub version: u32,
    pub payload_json: String,
    pub attachments: Vec<StageClipboardAttachment>,
    pub expected_system_text: Option<String>,
    pub expected_system_kind: String,
}

#[derive(Debug, Clone)]
struct StageClipboardEntry {
    payload: StageClipboardPayload,
    system_clipboard_seq: Option<u32>,
}

#[derive(Default)]
pub struct SharedStageClipboard(Mutex<Option<StageClipboardEntry>>);

fn get_system_clipboard_seq() -> Option<u32> {
    #[cfg(target_os = "windows")]
    {
        Some(unsafe { windows::Win32::System::DataExchange::GetClipboardSequenceNumber() })
    }
    #[cfg(not(target_os = "windows"))]
    {
        None
    }
}

impl SharedStageClipboard {
    pub fn set_with_seq(&self, payload: StageClipboardPayload, seq: Option<u32>) {
        let mut guard = self.0.lock().unwrap_or_else(|e| e.into_inner());
        *guard = Some(StageClipboardEntry {
            payload,
            system_clipboard_seq: seq,
        });
    }

    pub fn get_with_seq(&self, current_seq: Option<u32>) -> Option<StageClipboardPayload> {
        let mut guard = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let entry = guard.as_ref()?;
        if let (Some(saved), Some(cur)) = (entry.system_clipboard_seq, current_seq) {
            if saved != cur {
                *guard = None;
                return None;
            }
        }
        Some(entry.payload.clone())
    }

    pub fn clear(&self) {
        let mut guard = self.0.lock().unwrap_or_else(|e| e.into_inner());
        *guard = None;
    }
}

#[tauri::command]
pub fn clipboard_set_stage(
    state: State<SharedStageClipboard>,
    payload: StageClipboardPayload,
) -> Result<(), String> {
    let seq = get_system_clipboard_seq();
    state.set_with_seq(payload, seq);
    Ok(())
}

#[tauri::command]
pub fn clipboard_get_stage(
    state: State<SharedStageClipboard>,
) -> Result<Option<StageClipboardPayload>, String> {
    let seq = get_system_clipboard_seq();
    Ok(state.get_with_seq(seq))
}

#[tauri::command]
pub fn clipboard_clear_stage(state: State<SharedStageClipboard>) -> Result<(), String> {
    state.clear();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_payload() -> StageClipboardPayload {
        StageClipboardPayload {
            version: 2,
            payload_json: "{\"entities\":[]}".to_string(),
            attachments: vec![StageClipboardAttachment {
                id: "att-1".to_string(),
                mime_type: "image/png".to_string(),
                base64_data: "AQID".to_string(),
            }],
            expected_system_text: Some("hello".to_string()),
            expected_system_kind: "text".to_string(),
        }
    }

    #[test]
    fn set_and_repeated_get_returns_cloned_payload() {
        let clipboard = SharedStageClipboard::default();
        let payload = sample_payload();
        clipboard.set_with_seq(payload.clone(), Some(42));

        assert_eq!(clipboard.get_with_seq(Some(42)), Some(payload.clone()));
        assert_eq!(clipboard.get_with_seq(Some(42)), Some(payload));
    }

    #[test]
    fn clear_empties_state() {
        let clipboard = SharedStageClipboard::default();
        clipboard.set_with_seq(sample_payload(), Some(10));
        clipboard.clear();

        assert_eq!(clipboard.get_with_seq(Some(10)), None);
    }

    #[test]
    fn changing_sequence_number_invalidates_and_clears_state() {
        let clipboard = SharedStageClipboard::default();
        clipboard.set_with_seq(sample_payload(), Some(100));

        assert_eq!(clipboard.get_with_seq(Some(101)), None);
        assert_eq!(clipboard.get_with_seq(Some(100)), None);
    }

    #[test]
    fn none_sequence_number_keeps_payload_valid() {
        let clipboard = SharedStageClipboard::default();
        let payload = sample_payload();
        clipboard.set_with_seq(payload.clone(), None);

        assert_eq!(clipboard.get_with_seq(None), Some(payload));
    }
}
