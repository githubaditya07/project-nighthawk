pub mod db;
pub mod extra_handlers;

use axum::{
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        DefaultBodyLimit, Multipart, Path, State,
    },
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{delete, get, post},
    Json, Router,
};
use chaos_crypto::{
    compute_merkle_root, export_benchmarks_csv, format_hex_preview, hash_bytes,
    strip_exif_metadata, verify_shard,
};
use core_codec::{encode_rs84, reconstruct_and_regenerate, DATA_SHARDS, TOTAL_SHARDS};
use mesh_node::{MeshManager, NodeInspectResponse, TOTAL_NODES};
use serde::{Deserialize, Serialize};
use shared::{
    BenchmarkRun, FileManifest, NetworkImpairment, NodeStatus, ShardKind, ShardMeta,
    SystemSnapshot, TelemetryEvent,
};
use std::{
    path::{Path as StdPath, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::Instant,
};
use tokio::sync::{broadcast, RwLock};
use tower_http::{
    cors::CorsLayer,
    services::{ServeDir, ServeFile},
};
use uuid::Uuid;

pub struct ApiError {
    pub status: StatusCode,
    pub error: String,
    pub valid_shards: Option<usize>,
    pub required_shards: Option<usize>,
}

impl ApiError {
    pub fn new(status: StatusCode, error: impl Into<String>) -> Self {
        Self {
            status,
            error: error.into(),
            valid_shards: None,
            required_shards: None,
        }
    }

    pub fn with_shard_counts(mut self, valid: usize, required: usize) -> Self {
        self.valid_shards = Some(valid);
        self.required_shards = Some(required);
        self
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let mut obj = serde_json::json!({ "error": self.error });
        if let Some(v) = self.valid_shards {
            obj["valid_shards"] = serde_json::json!(v);
        }
        if let Some(r) = self.required_shards {
            obj["required_shards"] = serde_json::json!(r);
        }
        (self.status, Json(obj)).into_response()
    }
}

fn vault_dir(data_dir: &StdPath) -> PathBuf {
    data_dir.join("vault")
}

async fn save_vault_manifest(data_dir: &StdPath, manifest: &FileManifest) -> Result<(), String> {
    let dir = vault_dir(data_dir);
    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(|e| format!("Failed to create vault dir: {}", e))?;
    let json = serde_json::to_vec_pretty(manifest)
        .map_err(|e| format!("Failed to serialize manifest: {}", e))?;
    tokio::fs::write(dir.join("manifest.json"), json)
        .await
        .map_err(|e| format!("Failed to write vault manifest: {}", e))
}

async fn save_vault_bytes(data_dir: &StdPath, filename: &str, bytes: &[u8]) -> Result<(), String> {
    let dir = vault_dir(data_dir);
    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(|e| format!("Failed to create vault dir: {}", e))?;
    tokio::fs::write(dir.join(filename), bytes)
        .await
        .map_err(|e| format!("Failed to write vault {}: {}", filename, e))
}

async fn remove_vault_file(data_dir: &StdPath, filename: &str) {
    let path = vault_dir(data_dir).join(filename);
    let _ = tokio::fs::remove_file(path).await;
}

async fn wipe_vault(data_dir: &StdPath) {
    let dir = vault_dir(data_dir);
    for name in ["manifest.json", "original.bin", "reconstructed.bin"] {
        let p = dir.join(name);
        if p.exists() {
            let _ = tokio::fs::remove_file(p).await;
        }
    }
}

struct LoadedVault {
    manifest: Option<FileManifest>,
    original_bytes: Option<Vec<u8>>,
    reconstructed_bytes: Option<Vec<u8>>,
    reconstructed_blake3: Option<String>,
    integrity_verified: Option<bool>,
    cached_shards: Vec<Option<Vec<u8>>>,
}

async fn load_vault_on_startup(data_dir: &StdPath, mesh: &MeshManager) -> LoadedVault {
    let dir = vault_dir(data_dir);
    let manifest_path = dir.join("manifest.json");
    let manifest = match tokio::fs::read(&manifest_path).await {
        Ok(bytes) => serde_json::from_slice::<FileManifest>(&bytes).ok(),
        Err(_) => None,
    };

    let original_bytes = tokio::fs::read(dir.join("original.bin")).await.ok();
    let reconstructed_bytes = tokio::fs::read(dir.join("reconstructed.bin")).await.ok();

    let (reconstructed_blake3, integrity_verified) = match (&manifest, &reconstructed_bytes) {
        (Some(m), Some(bytes)) => {
            let h = hash_bytes(bytes);
            let ok = h == m.original_blake3;
            (Some(h), Some(ok))
        }
        _ => (None, None),
    };

    let mut cached_shards = vec![None; TOTAL_SHARDS];
    if let Some(ref m) = manifest {
        let zero_imp = NetworkImpairment::default();
        for i in 0..TOTAL_SHARDS {
            let node_id = i + 1;
            if let Ok((bytes, _)) = mesh.read_shard(node_id, i, &zero_imp).await {
                if i < m.shards.len() {
                    let (matches, _) = verify_shard(&bytes, &m.shards[i].blake3_hash);
                    if matches {
                        cached_shards[i] = Some(bytes);
                    } else {
                        let _ = mesh.mark_node_degraded(node_id).await;
                    }
                }
            }
        }
    }

    LoadedVault {
        manifest,
        original_bytes,
        reconstructed_bytes,
        reconstructed_blake3,
        integrity_verified,
        cached_shards,
    }
}

fn get_iso_timestamp() -> String {
    let now = std::time::SystemTime::now();
    let dt: chrono::DateTime<chrono::Utc> = now.into();
    dt.to_rfc3339()
}

pub struct GatewayState {
    pub data_dir: PathBuf,
    pub db: sqlx::SqlitePool,
    pub scrubber_enabled: Arc<AtomicBool>,
    pub mesh: MeshManager,
    pub manifest: Option<FileManifest>,
    pub original_bytes: Option<Vec<u8>>,
    pub impairment: NetworkImpairment,
    pub benchmarks: Vec<BenchmarkRun>,
    pub reconstructed_bytes: Option<Vec<u8>>,
    pub reconstructed_blake3: Option<String>,
    pub integrity_verified: Option<bool>,
    pub last_encode_ms: u128,
    pub last_reconstruction_ms: u128,
    pub last_healing_ms: u128,
    pub cached_shards: Vec<Option<Vec<u8>>>,
}

#[derive(Clone)]
pub struct AppState {
    pub inner: Arc<RwLock<GatewayState>>,
    pub tx: broadcast::Sender<TelemetryEvent>,
}

impl AppState {
    pub fn broadcast(&self, event: TelemetryEvent) {
        let _ = self.tx.send(event);
    }
}

#[derive(Deserialize)]
pub struct KillRequest {
    pub count: Option<usize>,
    pub random: Option<bool>,
    pub node_ids: Option<Vec<usize>>,
}

#[derive(Deserialize)]
pub struct CorruptRequest {
    pub node_id: Option<usize>,
}

#[derive(Deserialize)]
pub struct NetworkRequest {
    pub packet_loss_pct: f64,
    pub latency_ms: u64,
}

#[derive(Serialize)]
pub struct KillResponse {
    pub status: String,
    pub killed_nodes: Vec<usize>,
    pub active_nodes: usize,
    pub redundancy_level: String,
}

#[derive(Serialize)]
pub struct CorruptResponse {
    pub status: String,
    pub node_id: usize,
    pub corrupted_shard_id: usize,
    pub message: String,
}

#[derive(Serialize)]
pub struct ReconstructResponse {
    pub status: String,
    pub surviving_shards: usize,
    pub rejected_shards: Vec<usize>,
    pub original_blake3: String,
    pub reconstructed_blake3: String,
    pub matched: bool,
    pub reconstruction_ms: u128,
    pub can_download: bool,
}

#[derive(Serialize)]
pub struct HealResponse {
    pub status: String,
    pub restored_nodes: Vec<usize>,
    pub regenerated_shards: Vec<usize>,
    pub healing_ms: u128,
    pub active_nodes: usize,
    pub redundancy_level: String,
}

#[derive(Serialize)]
pub struct GenericMessageResponse {
    pub status: String,
    pub message: String,
}

#[derive(Serialize)]
pub struct ReviveResponse {
    pub status: String,
    pub node_id: usize,
    pub active_nodes: usize,
}

#[derive(Serialize)]
pub struct RouletteResponse {
    pub status: String,
    pub killed_nodes: Vec<usize>,
    pub corrupted_node_id: Option<usize>,
    pub packet_loss_pct: f64,
    pub active_nodes: usize,
    pub redundancy_level: String,
}

#[derive(Serialize)]
pub struct LostByteRange {
    pub shard_id: usize,
    pub node_id: usize,
    pub start_byte: usize,
    pub end_byte: usize,
    pub reason: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum ShardHealthState {
    Valid,
    Offline,
    Corrupted,
    Missing,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MeshHealthReport {
    pub shard_states: Vec<ShardHealthState>,
    pub valid_shards: usize,
    pub valid_data_shards: usize,
    pub valid_parity_shards: usize,
    pub offline_shards: usize,
    pub corrupted_shards: usize,
    pub missing_shards: usize,
    pub total_invalid_shards: usize,
    pub raw_data_loss_pct: f64,
    pub mesh_redundancy_loss_pct: f64,
    pub is_recoverable: bool,
    pub status_banner: String,
}

pub async fn evaluate_mesh_health(app: &AppState) -> (MeshHealthReport, Vec<Option<Vec<u8>>>) {
    let (mesh, manifest) = {
        let state = app.inner.read().await;
        (state.mesh.clone(), state.manifest.clone())
    };
    let nodes = mesh.get_nodes().await;
    let zero_imp = NetworkImpairment::default();

    let mut shard_states = Vec::with_capacity(TOTAL_SHARDS);
    let mut verified_shards: Vec<Option<Vec<u8>>> = vec![None; TOTAL_SHARDS];

    let mut valid_shards = 0usize;
    let mut valid_data_shards = 0usize;
    let mut valid_parity_shards = 0usize;
    let mut offline_shards = 0usize;
    let mut corrupted_shards = 0usize;
    let mut missing_shards = 0usize;

    for i in 0..TOTAL_SHARDS {
        let node_id = i + 1;
        let node_status = nodes
            .iter()
            .find(|n| n.node_id == node_id)
            .map(|n| n.status.clone())
            .unwrap_or(NodeStatus::Offline);

        let Some(ref m) = manifest else {
            missing_shards += 1;
            shard_states.push(ShardHealthState::Missing);
            continue;
        };

        if node_status == NodeStatus::Offline {
            offline_shards += 1;
            shard_states.push(ShardHealthState::Offline);
            continue;
        }

        match mesh.read_shard(node_id, i, &zero_imp).await {
            Ok((bytes, _)) => {
                let expected_hash = m
                    .shards
                    .get(i)
                    .map(|s| s.blake3_hash.as_str())
                    .unwrap_or("");
                let (matches, _) = verify_shard(&bytes, expected_hash);
                if matches {
                    valid_shards += 1;
                    if i < DATA_SHARDS {
                        valid_data_shards += 1;
                    } else {
                        valid_parity_shards += 1;
                    }
                    verified_shards[i] = Some(bytes);
                    shard_states.push(ShardHealthState::Valid);
                } else {
                    corrupted_shards += 1;
                    shard_states.push(ShardHealthState::Corrupted);
                }
            }
            Err(_) => {
                corrupted_shards += 1;
                shard_states.push(ShardHealthState::Corrupted);
            }
        }
    }

    let total_invalid_shards = offline_shards + corrupted_shards;
    let raw_data_loss_pct = if manifest.is_some() {
        ((DATA_SHARDS - valid_data_shards) as f64 / DATA_SHARDS as f64) * 100.0
    } else {
        0.0
    };
    let mesh_redundancy_loss_pct = (total_invalid_shards as f64 / TOTAL_SHARDS as f64) * 100.0;
    let is_recoverable = manifest.is_some() && valid_shards >= DATA_SHARDS;

    let status_banner = if manifest.is_none() {
        "Standby — Upload a file to initialize RS(8,4) mesh".to_string()
    } else if !is_recoverable {
        format!(
            "CRITICAL: RECONSTRUCTION NOT POSSIBLE ({}/12 valid shards — below k=8 threshold)",
            valid_shards
        )
    } else if valid_data_shards == DATA_SHARDS && valid_parity_shards < 4 {
        format!(
            "All 8 Data Shards Intact — Parity Redundancy Depleted to {}/4",
            valid_parity_shards
        )
    } else if valid_shards == TOTAL_SHARDS {
        "Optimal (12/12 Valid Shards — Full 1.50x RS(8,4) Redundancy)".to_string()
    } else {
        format!(
            "Degraded ({}/12 Valid Shards — RS(8,4) Recovery Guaranteed)",
            valid_shards
        )
    };

    (
        MeshHealthReport {
            shard_states,
            valid_shards,
            valid_data_shards,
            valid_parity_shards,
            offline_shards,
            corrupted_shards,
            missing_shards,
            total_invalid_shards,
            raw_data_loss_pct,
            mesh_redundancy_loss_pct,
            is_recoverable,
            status_banner,
        },
        verified_shards,
    )
}

#[derive(Serialize)]
pub struct FileStagesResponse {
    pub filename: String,
    pub is_text: bool,
    pub original_size: usize,
    pub original_blake3: String,
    pub original_text_preview: String,
    pub original_hex_preview: String,
    pub valid_shards: usize,
    pub surviving_data_shards: usize,
    pub surviving_parity_shards: usize,
    pub offline_shards: usize,
    pub corrupted_shards: usize,
    pub total_invalid_shards: usize,
    pub raw_data_loss_pct: f64,
    pub mesh_redundancy_loss_pct: f64,
    pub is_recoverable: bool,
    pub status_banner: String,
    pub missing_bytes: usize,
    pub missing_pct: f64,
    pub degraded_blake3: String,
    pub degraded_hash_matched: bool,
    pub degraded_text_preview: String,
    pub degraded_hex_preview: String,
    pub lost_byte_ranges: Vec<LostByteRange>,
    pub reconstructed_available: bool,
    pub reconstructed_size: Option<usize>,
    pub reconstructed_blake3: Option<String>,
    pub reconstructed_text_preview: Option<String>,
    pub reconstructed_hex_preview: Option<String>,
    pub matched: bool,
}

#[derive(Serialize)]
pub struct CorruptedShardPreviewResponse {
    pub node_id: usize,
    pub shard_id: usize,
    pub is_corrupt: bool,
    pub file_path: String,
    pub size_bytes: usize,
    pub expected_blake3: String,
    pub actual_blake3: String,
    pub clean_text_preview: String,
    pub corrupted_text_preview: String,
    pub clean_hex_bytes: Vec<String>,
    pub corrupted_hex_bytes: Vec<String>,
    pub diff_indices: Vec<usize>,
}

pub async fn create_app_state(data_dir: PathBuf) -> AppState {
    let db = db::init_db(&data_dir)
        .await
        .expect("Failed to initialize SQLite database");
    let mesh = MeshManager::new(&data_dir);
    let loaded = load_vault_on_startup(&data_dir, &mesh).await;
    let (tx, _rx) = broadcast::channel::<TelemetryEvent>(512);
    let scrubber_enabled = Arc::new(AtomicBool::new(false));

    // Migrate active manifest into SQLite vault_files if missing
    if let Some(ref m) = loaded.manifest {
        let exists: Option<(String,)> =
            sqlx::query_as("SELECT file_id FROM vault_files WHERE file_id = ?")
                .bind(&m.file_id)
                .fetch_optional(&db)
                .await
                .unwrap_or(None);
        if exists.is_none() {
            let mime = content_type_for_filename(&m.filename);
            let now = chrono::Utc::now().to_rfc3339();
            let _ = sqlx::query(
                "INSERT INTO vault_files (file_id, user_id, filename, mime_type, original_size, original_blake3, merkle_root, encrypted_client_side, exif_stripped, in_locked_safe, starred, archived, trashed, local_offloaded, album, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0, 0, 0, 0, NULL, ?)",
            )
            .bind(&m.file_id)
            .bind(db::DEMO_USER_ID)
            .bind(&m.filename)
            .bind(mime)
            .bind(m.original_size as i64)
            .bind(&m.original_blake3)
            .bind(&m.merkle_root)
            .bind(&now)
            .execute(&db)
            .await;
        }
    }

    let app = AppState {
        inner: Arc::new(RwLock::new(GatewayState {
            data_dir,
            db,
            scrubber_enabled,
            mesh,
            manifest: loaded.manifest,
            original_bytes: loaded.original_bytes,
            impairment: NetworkImpairment::default(),
            benchmarks: Vec::new(),
            reconstructed_bytes: loaded.reconstructed_bytes,
            reconstructed_blake3: loaded.reconstructed_blake3,
            integrity_verified: loaded.integrity_verified,
            last_encode_ms: 0,
            last_reconstruction_ms: 0,
            last_healing_ms: 0,
            cached_shards: loaded.cached_shards,
        })),
        tx,
    };

    // Spawn 15-second Autonomous Background Scrubber
    let scrubber_app = app.clone();
    tokio::spawn(async move {
        let mut ticker = tokio::time::interval(std::time::Duration::from_secs(15));
        ticker.tick().await;
        loop {
            ticker.tick().await;
            let enabled = scrubber_app
                .inner
                .read()
                .await
                .scrubber_enabled
                .load(Ordering::Relaxed);
            if !enabled {
                continue;
            }
            let (health, _) = evaluate_mesh_health(&scrubber_app).await;
            if health.is_recoverable && health.valid_shards < TOTAL_SHARDS {
                let _ = handle_heal(State(scrubber_app.clone())).await;
            }
        }
    });

    // Spawn OS Folder Auto-Sync Watcher (notify crate)
    extra_handlers::spawn_os_folder_watcher(app.clone());

    app
}

pub fn build_router(state: AppState) -> Router {
    let cors = CorsLayer::permissive();
    let ui_dist = std::env::var("STATIC_DIR")
        .or_else(|_| std::env::var("NIGHTHAWK_UI_DIST"))
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("./war-room-ui/dist"));
    let serve_dir = ServeDir::new(&ui_dist).fallback(ServeFile::new(ui_dist.join("index.html")));

    Router::new()
        .route("/api/state", get(handle_get_state))
        .route("/api/mesh/health", get(handle_mesh_health))
        .route("/api/upload", post(handle_upload))
        .route("/api/auth/register", post(extra_handlers::handle_register))
        .route("/api/auth/login", post(extra_handlers::handle_login))
        .route("/api/auth/demo-login", post(extra_handlers::handle_demo_login))
        .route("/api/auth/me", get(extra_handlers::handle_auth_me))
        .route("/api/auth/verify-safe-pin", post(extra_handlers::handle_verify_safe_pin))
        .route("/api/plans", get(extra_handlers::handle_get_plans))
        .route("/api/plans/select", post(extra_handlers::handle_select_plan))
        .route("/api/vault", get(extra_handlers::handle_get_vault))
        .route("/api/vault/seed-demo", post(extra_handlers::handle_seed_demo))
        .route("/api/vault/{file_id}/stream", get(extra_handlers::handle_vault_stream))
        .route("/api/vault/{file_id}/activate", post(extra_handlers::handle_vault_activate))
        .route("/api/vault/{file_id}/damaged-preview", get(extra_handlers::handle_vault_damaged_preview))
        .route("/api/vault/{file_id}/certificate", get(extra_handlers::handle_vault_certificate))
        .route("/api/vault/{file_id}/star", post(extra_handlers::handle_vault_star))
        .route("/api/vault/{file_id}/archive", post(extra_handlers::handle_vault_archive))
        .route("/api/vault/{file_id}/trash", post(extra_handlers::handle_vault_trash))
        .route("/api/vault/{file_id}/offload", post(extra_handlers::handle_vault_offload))
        .route("/api/vault/{file_id}/safe", post(extra_handlers::handle_vault_safe))
        .route("/api/vault/{file_id}/album", post(extra_handlers::handle_vault_album))
        .route("/api/vault/{file_id}/permanent", delete(extra_handlers::handle_vault_permanent_delete))
        .route("/api/vault/{file_id}/share", post(extra_handlers::handle_create_share))
        .route("/api/transfers/send", post(extra_handlers::handle_transfer_send))
        .route("/api/transfers/inbox", get(extra_handlers::handle_transfer_inbox))
        .route("/api/transfers/{id}/receive", post(extra_handlers::handle_transfer_receive))
        .route("/api/share/links", get(extra_handlers::handle_list_share_links))
        .route("/api/share/{token}/stream", get(extra_handlers::handle_share_stream))
        .route("/api/share/{token}/revoke", post(extra_handlers::handle_revoke_share))
        .route("/share/{token}", get(extra_handlers::handle_share_page))
        .route("/api/security/audit-logs", get(extra_handlers::handle_security_audit_logs))
        .route("/api/scrubber/toggle", post(extra_handlers::handle_scrubber_toggle))
        .route("/api/sync/folder", get(extra_handlers::handle_get_sync_folder).post(extra_handlers::handle_set_sync_folder))
        .route("/api/network/lan-info", get(extra_handlers::handle_lan_info))
        .route("/mobile-sync", get(extra_handlers::handle_mobile_sync_page))
        .route("/api/file/stages", get(handle_file_stages))
        .route("/api/nodes/register", post(extra_handlers::handle_node_register))
        .route("/api/nodes/heartbeat", post(extra_handlers::handle_node_heartbeat))
        .route("/api/nodes/{id}/health", get(handle_node_health))
        .route("/api/nodes/{id}/revive", post(handle_node_revive))
        .route("/api/node/{node_id}/inspect", get(handle_node_inspect))
        .route("/api/shard/{node_id}/corrupted-preview", get(handle_corrupted_shard_preview))
        .route("/api/chaos/kill", post(handle_chaos_kill))
        .route("/api/chaos/corrupt", post(handle_chaos_corrupt))
        .route("/api/chaos/network", post(handle_chaos_network))
        .route("/api/chaos/roulette", post(handle_chaos_roulette))
        .route("/api/reconstruct", post(handle_reconstruct))
        .route("/api/heal", post(handle_heal))
        .route("/api/download", get(handle_download))
        .route("/api/download/degraded", get(handle_download_degraded))
        .route("/api/benchmarks/export", get(handle_benchmarks_export))
        .route("/api/system/reset", post(handle_system_reset))
        .route("/ws/telemetry", get(handle_ws_telemetry))
        .fallback_service(serve_dir)
        .layer(cors)
        .layer(DefaultBodyLimit::max(100 * 1024 * 1024))
        .with_state(state)
}

pub async fn run() {
    tracing_subscriber::fmt::init();

    let data_dir = std::env::var("DATA_DIR")
        .or_else(|_| std::env::var("NIGHTHAWK_DATA_DIR"))
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("./data"));

    let state = create_app_state(data_dir).await;
    let app = build_router(state);

    let port = std::env::var("PORT").unwrap_or_else(|_| "8080".to_string());
    let bind_addr = format!("0.0.0.0:{}", port);
    let listener = tokio::net::TcpListener::bind(&bind_addr)
        .await
        .unwrap_or_else(|e| panic!("Failed to bind to {}: {}", bind_addr, e));

    let lan_mode = std::env::var("MESH_NODE_URLS")
        .or_else(|_| std::env::var("NIGHTHAWK_NODE_URLS"))
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false);

    println!("============================================================");
    println!("  PROJECT NIGHTHAWK — AXUM GATEWAY READY");
    println!("  Listening on http://{}", bind_addr);
    println!("  Telemetry stream: ws://{}/ws/telemetry", bind_addr);
    println!(
        "  Mesh Mode: {}",
        if lan_mode {
            "Distributed Multi-Laptop LAN Workers (NIGHTHAWK_NODE_URLS)"
        } else {
            "Local Disk Vaults (./data/node_01..12)"
        }
    );
    println!("============================================================");

    axum::serve(listener, app).await.unwrap();
}

async fn handle_mesh_health(State(app): State<AppState>) -> Json<MeshHealthReport> {
    let (health, _) = evaluate_mesh_health(&app).await;
    Json(health)
}

async fn handle_get_state(
    State(app): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<SystemSnapshot>, ApiError> {
    let user_id = extra_handlers::resolve_user_id_or_demo(&headers, None)?;
    let (nodes, active_nodes, manifest, impairment, benchmarks, reconstructed_blake3, integrity_verified, can_download, db) = {
        let state = app.inner.read().await;
        let nodes = state.mesh.get_nodes().await;
        let active_nodes = state.mesh.get_active_count().await;
        let can_download = state.reconstructed_bytes.is_some()
            && state.integrity_verified == Some(true);
        (
            nodes,
            active_nodes,
            state.manifest.clone(),
            state.impairment.clone(),
            state.benchmarks.clone(),
            state.reconstructed_blake3.clone(),
            state.integrity_verified,
            can_download,
            state.db.clone(),
        )
    };

    let (active_plan, plan_name, storage_limit_bytes, logical_used_bytes) =
        db::get_user_quota(&db, &user_id)
            .await
            .unwrap_or_else(|_| ("starter_free".to_string(), "Starter Free".to_string(), 15 * db::GB, 0));
    let physical_mesh_bytes = ((logical_used_bytes as f64) * 1.5).round() as u64;
    let replication_3x_equivalent_bytes = logical_used_bytes * 3;

    let redundancy_level = if active_nodes == 12 {
        "Optimal (1.50x RS(8,4))".to_string()
    } else if active_nodes >= 8 {
        format!("Degraded ({}/12 surviving - Minimum 8 required)", active_nodes)
    } else {
        format!("Critical Failure ({}/12 surviving - Redundancy Lost)", active_nodes)
    };

    Ok(Json(SystemSnapshot {
        nodes,
        manifest,
        impairment,
        active_nodes,
        redundancy_level,
        benchmarks,
        reconstructed_blake3,
        integrity_verified,
        can_download,
        active_plan,
        plan_name,
        storage_limit_bytes,
        logical_used_bytes,
        physical_mesh_bytes,
        replication_3x_equivalent_bytes,
    }))
}

async fn handle_upload(
    State(app): State<AppState>,
    headers: HeaderMap,
    mut multipart: Multipart,
) -> Result<Json<FileManifest>, ApiError> {
    let user_id = extra_handlers::resolve_user_id_or_demo(&headers, None)?;
    let mut file_name = "payload.bin".to_string();
    let mut file_bytes = Vec::new();
    let mut encrypted_client_side = false;
    let mut strip_exif = true;
    let mut album: Option<String> = None;
    let mut in_locked_safe = false;

    while let Ok(Some(field)) = multipart.next_field().await {
        let fname = field.name().unwrap_or("").to_string();
        if fname == "file" {
            if let Some(name) = field.file_name() {
                file_name = name.to_string();
            }
            if let Ok(bytes) = field.bytes().await {
                file_bytes = bytes.to_vec();
            }
        } else if fname == "encrypted_client_side" {
            if let Ok(val) = field.text().await {
                encrypted_client_side = val == "true" || val == "1";
            }
        } else if fname == "strip_exif" {
            if let Ok(val) = field.text().await {
                strip_exif = val != "false" && val != "0";
            }
        } else if fname == "album" {
            if let Ok(val) = field.text().await {
                let trimmed = val.trim().to_string();
                if !trimmed.is_empty() {
                    album = Some(trimmed);
                }
            }
        } else if fname == "in_locked_safe" {
            if let Ok(val) = field.text().await {
                in_locked_safe = val == "true" || val == "1";
            }
        }
    }

    if file_bytes.is_empty() {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "File payload is empty",
        ));
    }

    let (data_dir, impairment, db) = {
        let s = app.inner.read().await;
        (s.data_dir.clone(), s.impairment.clone(), s.db.clone())
    };

    // Enforce plan storage quota
    let (_, _, storage_limit_bytes, logical_used_bytes) = db::get_user_quota(&db, &user_id)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e))?;
    if logical_used_bytes.saturating_add(file_bytes.len() as u64) > storage_limit_bytes {
        return Err(ApiError::new(
            StatusCode::PAYMENT_REQUIRED,
            "Storage quota exceeded — upgrade plan in Plans & Quota",
        ));
    }

    let mime_type = if encrypted_client_side {
        "application/octet-stream"
    } else {
        content_type_for_filename(&file_name)
    };

    let mut exif_stripped = false;
    if strip_exif && !encrypted_client_side {
        let (cleaned, did_strip) = strip_exif_metadata(&file_bytes, mime_type);
        if did_strip {
            file_bytes = cleaned;
            exif_stripped = true;
            db::log_security_event(
                &db,
                Some(&user_id),
                "EXIF_GPS_STRIPPED",
                "INFO",
                &format!("Stripped EXIF/GPS metadata from {} prior to sharding", file_name),
            )
            .await;
        }
    }

    if encrypted_client_side {
        db::log_security_event(
            &db,
            Some(&user_id),
            "CLIENT_E2EE_UPLOAD",
            "INFO",
            &format!("Ingested zero-knowledge AES-256-GCM ciphertext for {}", file_name),
        )
        .await;
    }

    let start = Instant::now();
    let original_blake3 = hash_bytes(&file_bytes);

    let (shards, shard_len) = encode_rs84(&file_bytes)
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, format!("RS(8,4) encode error: {}", e)))?;

    let mut shard_hashes = Vec::with_capacity(TOTAL_SHARDS);
    let mut shard_metas = Vec::with_capacity(TOTAL_SHARDS);

    for (i, shard) in shards.iter().enumerate() {
        let hash = hash_bytes(shard);
        shard_hashes.push(hash.clone());

        shard_metas.push(ShardMeta {
            shard_id: i,
            kind: if i < DATA_SHARDS {
                ShardKind::Data
            } else {
                ShardKind::Parity
            },
            size_bytes: shard_len,
            blake3_hash: hash,
            node_id: i + 1,
            is_corrupt: false,
        });
    }

    let merkle_root = compute_merkle_root(&shard_hashes);
    let encode_ms = start.elapsed().as_millis();
    let file_id = Uuid::new_v4().to_string();

    let manifest = FileManifest {
        file_id: file_id.clone(),
        filename: file_name.clone(),
        original_size: file_bytes.len(),
        original_blake3: original_blake3.clone(),
        merkle_root: merkle_root.clone(),
        storage_overhead: 1.50,
        shards: shard_metas.clone(),
    };

    // Write all 12 shards to their respective nodes
    for (i, shard) in shards.iter().enumerate() {
        let node_id = i + 1;
        let droplet = app
            .inner
            .read()
            .await
            .mesh
            .write_shard(node_id, i, shard, &impairment)
            .await
            .map_err(|e| {
                ApiError::new(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    format!("Failed writing shard {} to node {}: {}", i, node_id, e),
                )
            })?;

        app.broadcast(TelemetryEvent::ShardDistributed {
            shard_id: i,
            node_id,
            size_bytes: shard_len,
        });

        app.broadcast(TelemetryEvent::DropletProgress {
            packet_loss_pct: droplet.packet_loss_pct,
            sent_droplets: droplet.sent_droplets,
            lost_droplets: droplet.lost_droplets,
            received_droplets: droplet.received_droplets,
            decoded: droplet.decoded,
        });
    }

    save_vault_manifest(&data_dir, &manifest)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e))?;
    save_vault_bytes(&data_dir, "original.bin", &file_bytes)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e))?;
    let files_dir = data_dir.join("vault").join("files");
    let _ = tokio::fs::create_dir_all(&files_dir).await;
    let _ = tokio::fs::write(files_dir.join(format!("{}.bin", file_id)), &file_bytes).await;
    remove_vault_file(&data_dir, "reconstructed.bin").await;

    let now = chrono::Utc::now().to_rfc3339();
    sqlx::query(
        "INSERT INTO vault_files (file_id, user_id, filename, mime_type, original_size, original_blake3, merkle_root, encrypted_client_side, exif_stripped, in_locked_safe, starred, archived, trashed, local_offloaded, album, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0, ?, ?)",
    )
    .bind(&file_id)
    .bind(&user_id)
    .bind(&file_name)
    .bind(mime_type)
    .bind(file_bytes.len() as i64)
    .bind(&original_blake3)
    .bind(&merkle_root)
    .bind(if encrypted_client_side { 1i64 } else { 0i64 })
    .bind(if exif_stripped { 1i64 } else { 0i64 })
    .bind(if in_locked_safe { 1i64 } else { 0i64 })
    .bind(album)
    .bind(&now)
    .execute(&db)
    .await
    .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    app.broadcast(TelemetryEvent::FileEncoded {
        manifest: manifest.clone(),
        encode_ms,
    });

    app.broadcast(TelemetryEvent::Log {
        timestamp: get_iso_timestamp(),
        level: "INFO".to_string(),
        code: "FILE_ENCODED".to_string(),
        message: format!(
            "Uploaded '{}' ({} bytes). RS(8,4) generated 12 shards. Merkle root: {} in {}ms",
            file_name,
            file_bytes.len(),
            &merkle_root[..12],
            encode_ms
        ),
    });

    // Update state
    {
        let mut state = app.inner.write().await;
        state.manifest = Some(manifest.clone());
        state.original_bytes = Some(file_bytes);
        state.last_encode_ms = encode_ms;
        state.reconstructed_bytes = None;
        state.reconstructed_blake3 = None;
        state.integrity_verified = None;
        state.cached_shards = shards.into_iter().map(Some).collect();
    }

    Ok(Json(manifest))
}

fn is_textual_payload(filename: &str, bytes: &[u8]) -> bool {
    let lower = filename.to_lowercase();
    let text_exts = [
        ".txt", ".json", ".csv", ".md", ".rs", ".ts", ".tsx", ".js", ".jsx",
        ".py", ".html", ".css", ".xml", ".yaml", ".yml", ".toml", ".log", ".sql",
    ];
    if text_exts.iter().any(|ext| lower.ends_with(ext)) {
        return true;
    }
    let sample = &bytes[..bytes.len().min(512)];
    if sample.is_empty() {
        return false;
    }
    std::str::from_utf8(sample).is_ok()
        && sample
            .iter()
            .all(|&b| b == b'\n' || b == b'\r' || b == b'\t' || (0x20..=0x7E).contains(&b) || b >= 0x80)
}

fn render_text_preview(bytes: &[u8], is_text: bool) -> String {
    let slice = &bytes[..bytes.len().min(2048)];
    if is_text {
        String::from_utf8_lossy(slice).into_owned()
    } else {
        slice
            .iter()
            .map(|&b| {
                if (0x20..=0x7E).contains(&b) || b == b'\n' || b == b'\r' || b == b'\t' {
                    b as char
                } else {
                    '.'
                }
            })
            .collect()
    }
}

fn format_sharded_hex_from_bytes(bytes: &[u8], shard_len: usize, label: &str) -> String {
    if bytes.is_empty() || shard_len == 0 {
        return format_hex_preview(bytes, 512);
    }
    let mut out = String::new();
    for i in 0..DATA_SHARDS {
        let start = (i * shard_len).min(bytes.len());
        let end = ((i + 1) * shard_len).min(bytes.len());
        if start >= end {
            break;
        }
        let sample = &bytes[start..end.min(start + 32)];
        out.push_str(&format!("[D{} · N{:02} · {}]\n", i, i + 1, label));
        out.push_str(&format_hex_preview(sample, 32));
        out.push_str("\n\n");
    }
    out.trim_end().to_string()
}

async fn handle_file_stages(
    State(app): State<AppState>,
) -> Result<Json<FileStagesResponse>, ApiError> {
    let (manifest, original_bytes, reconstructed_bytes, reconstructed_blake3, matched, mesh) = {
        let state = app.inner.read().await;
        let manifest = state
            .manifest
            .clone()
            .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "No active file uploaded"))?;
        (
            manifest,
            state.original_bytes.clone(),
            state.reconstructed_bytes.clone(),
            state.reconstructed_blake3.clone(),
            state.integrity_verified.unwrap_or(false),
            state.mesh.clone(),
        )
    };

    let shard_len = manifest.shards.first().map(|s| s.size_bytes).unwrap_or(0);
    let orig_slice_owned = original_bytes.unwrap_or_default();
    let is_text = is_textual_payload(&manifest.filename, &orig_slice_owned);
    let original_text_preview = render_text_preview(&orig_slice_owned, is_text);
    let original_hex_preview = format_sharded_hex_from_bytes(&orig_slice_owned, shard_len, "INTACT");

    let zero_imp = NetworkImpairment::default();

    let mut degraded_raw_bytes = Vec::with_capacity(manifest.original_size);
    let mut degraded_text_preview = String::new();
    let mut degraded_hex_preview = String::new();
    let mut lost_byte_ranges = Vec::new();
    let mut missing_bytes = 0usize;

    for i in 0..DATA_SHARDS {
        let node_id = i + 1;
        let start_byte = (i * shard_len).min(manifest.original_size);
        let end_byte = ((i + 1) * shard_len).min(manifest.original_size);
        let expected_len = end_byte.saturating_sub(start_byte);

        let shard_outcome: Result<Vec<u8>, &'static str> =
            match mesh.read_shard(node_id, i, &zero_imp).await {
                Ok((bytes, _)) => {
                    let expected_hash = manifest
                        .shards
                        .get(i)
                        .map(|s| s.blake3_hash.as_str())
                        .unwrap_or("");
                    let (ok, _) = verify_shard(&bytes, expected_hash);
                    if ok {
                        Ok(bytes)
                    } else {
                        Err("CORRUPT_BLAKE3_MISMATCH")
                    }
                }
                Err(_) => Err("NODE_OFFLINE"),
            };

        match shard_outcome {
            Ok(bytes) => {
                let valid_slice = &bytes[..bytes.len().min(expected_len)];
                degraded_raw_bytes.extend_from_slice(valid_slice);
                if valid_slice.len() < expected_len {
                    degraded_raw_bytes.resize(degraded_raw_bytes.len() + (expected_len - valid_slice.len()), 0);
                }

                if expected_len > 0 {
                    degraded_hex_preview.push_str(&format!("[D{} · N{:02} · OK]\n", i, node_id));
                    degraded_hex_preview.push_str(&format_hex_preview(valid_slice, 32));
                    degraded_hex_preview.push_str("\n\n");
                }

                if start_byte < 2048 {
                    let preview_end = end_byte.min(2048) - start_byte;
                    let preview_slice = &valid_slice[..valid_slice.len().min(preview_end)];
                    degraded_text_preview.push_str(&render_text_preview(preview_slice, is_text));
                }
            }
            Err(reason) => {
                missing_bytes += expected_len;
                degraded_raw_bytes.resize(degraded_raw_bytes.len() + expected_len, 0u8);
                lost_byte_ranges.push(LostByteRange {
                    shard_id: i,
                    node_id,
                    start_byte,
                    end_byte,
                    reason: reason.to_string(),
                });

                if expected_len > 0 {
                    let status_tag = if reason == "CORRUPT_BLAKE3_MISMATCH" {
                        "CORRUPT"
                    } else {
                        "LOST"
                    };
                    let zeros = vec![0u8; expected_len.min(32)];
                    degraded_hex_preview.push_str(&format!("[D{} · N{:02} · {}]\n", i, node_id, status_tag));
                    degraded_hex_preview.push_str(&format_hex_preview(&zeros, 32));
                    degraded_hex_preview.push_str("\n\n");
                }

                let marker = if reason == "CORRUPT_BLAKE3_MISMATCH" {
                    format!(
                        "\n[██ SHARD D{} CORRUPTED — NODE {:02} BLAKE3 MISMATCH ({} bytes) ██]\n",
                        i, node_id, expected_len
                    )
                } else {
                    format!(
                        "\n[██ SHARD D{} LOST — NODE {:02} OFFLINE ({} bytes) ██]\n",
                        i, node_id, expected_len
                    )
                };
                degraded_text_preview.push_str(&marker);
            }
        }
    }

    let degraded_blake3 = hash_bytes(&degraded_raw_bytes);
    let degraded_hash_matched = degraded_blake3 == manifest.original_blake3;
    let degraded_hex_preview = degraded_hex_preview.trim_end().to_string();
    let missing_pct = if manifest.original_size > 0 {
        (missing_bytes as f64 / manifest.original_size as f64) * 100.0
    } else {
        0.0
    };

    let (reconstructed_available, reconstructed_size, reconstructed_text_preview, reconstructed_hex_preview) =
        match &reconstructed_bytes {
            Some(bytes) => (
                true,
                Some(bytes.len()),
                Some(render_text_preview(bytes, is_text)),
                Some(format_sharded_hex_from_bytes(bytes, shard_len, "RESTORED")),
            ),
            None => (false, None, None, None),
        };

    let (health, _) = evaluate_mesh_health(&app).await;

    Ok(Json(FileStagesResponse {
        filename: manifest.filename,
        is_text,
        original_size: manifest.original_size,
        original_blake3: manifest.original_blake3,
        original_text_preview,
        original_hex_preview,
        valid_shards: health.valid_shards,
        surviving_data_shards: health.valid_data_shards,
        surviving_parity_shards: health.valid_parity_shards,
        offline_shards: health.offline_shards,
        corrupted_shards: health.corrupted_shards,
        total_invalid_shards: health.total_invalid_shards,
        raw_data_loss_pct: health.raw_data_loss_pct,
        mesh_redundancy_loss_pct: health.mesh_redundancy_loss_pct,
        is_recoverable: health.is_recoverable,
        status_banner: health.status_banner,
        missing_bytes,
        missing_pct,
        degraded_blake3,
        degraded_hash_matched,
        degraded_text_preview,
        degraded_hex_preview,
        lost_byte_ranges,
        reconstructed_available,
        reconstructed_size,
        reconstructed_blake3,
        reconstructed_text_preview,
        reconstructed_hex_preview,
        matched,
    }))
}

async fn handle_node_health(
    Path(id): Path<usize>,
    State(app): State<AppState>,
) -> Result<Json<shared::NodeInfo>, ApiError> {
    let node = app
        .inner
        .read()
        .await
        .mesh
        .get_node(id)
        .await
        .map_err(|e| ApiError::new(StatusCode::NOT_FOUND, e.to_string()))?;
    Ok(Json(node))
}

async fn handle_node_revive(
    Path(id): Path<usize>,
    State(app): State<AppState>,
) -> Result<Json<ReviveResponse>, ApiError> {
    let active = app
        .inner
        .read()
        .await
        .mesh
        .revive_node(id)
        .await
        .map_err(|e| ApiError::new(StatusCode::NOT_FOUND, e.to_string()))?;

    app.broadcast(TelemetryEvent::NodeStatusChanged {
        node_id: id,
        status: NodeStatus::Online,
        active_nodes: active,
    });

    app.broadcast(TelemetryEvent::Log {
        timestamp: get_iso_timestamp(),
        level: "INFO".to_string(),
        code: "NODE_REVIVED".to_string(),
        message: format!("Node {} manually revived back to Online. Active nodes: {}/12", id, active),
    });

    Ok(Json(ReviveResponse {
        status: "success".to_string(),
        node_id: id,
        active_nodes: active,
    }))
}

async fn handle_chaos_kill(
    State(app): State<AppState>,
    Json(payload): Json<KillRequest>,
) -> Result<Json<KillResponse>, ApiError> {
    {
        let state = app.inner.read().await;
        if state.manifest.is_none() {
            return Err(ApiError::new(
                StatusCode::BAD_REQUEST,
                "No file uploaded yet — upload a payload before running chaos simulation",
            ));
        }
    }

    let count = payload.count.unwrap_or(1).clamp(1, 12);
    let random = payload.random.unwrap_or(false);

    let (killed, active) = {
        let mut state = app.inner.write().await;
        state.reconstructed_bytes = None;
        state.reconstructed_blake3 = None;
        state.integrity_verified = None;
        state.mesh.kill_nodes(count, random, payload.node_ids).await
    };

    for node_id in &killed {
        app.broadcast(TelemetryEvent::NodeStatusChanged {
            node_id: *node_id,
            status: NodeStatus::Offline,
            active_nodes: active,
        });
    }

    let redundancy_level = if active >= 8 {
        format!("Degraded ({}/12 surviving - Minimum 8 required)", active)
    } else {
        format!("Critical Failure ({}/12 surviving - Redundancy Lost)", active)
    };

    app.broadcast(TelemetryEvent::RedundancyDegraded {
        surviving_shards: active,
        required_shards: DATA_SHARDS,
    });

    app.broadcast(TelemetryEvent::Log {
        timestamp: get_iso_timestamp(),
        level: "WARN".to_string(),
        code: "CHAOS_NODES_KILLED".to_string(),
        message: format!(
            "Chaos monkey took {} nodes offline: {:?}. Active nodes: {}/12",
            killed.len(),
            killed,
            active
        ),
    });

    Ok(Json(KillResponse {
        status: "success".to_string(),
        killed_nodes: killed,
        active_nodes: active,
        redundancy_level,
    }))
}

async fn handle_node_inspect(
    Path(node_id): Path<usize>,
    State(app): State<AppState>,
) -> Result<Json<NodeInspectResponse>, ApiError> {
    let mesh = app.inner.read().await.mesh.clone();
    let res = mesh
        .inspect_node(node_id)
        .await
        .map_err(|e| ApiError::new(StatusCode::NOT_FOUND, e.to_string()))?;
    Ok(Json(res))
}

async fn handle_corrupted_shard_preview(
    Path(node_id): Path<usize>,
    State(app): State<AppState>,
) -> Result<Json<CorruptedShardPreviewResponse>, ApiError> {
    if node_id == 0 || node_id > TOTAL_NODES {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            format!("Invalid node_id {} (expected 1..={})", node_id, TOTAL_NODES),
        ));
    }
    let shard_id = node_id - 1;

    let (mesh, manifest, original_bytes, cached_clean) = {
        let state = app.inner.read().await;
        (
            state.mesh.clone(),
            state.manifest.clone(),
            state.original_bytes.clone(),
            state.cached_shards.get(shard_id).cloned().flatten(),
        )
    };

    let disk_path = mesh.shard_file_path(node_id, shard_id);
    let disk_bytes = match mesh.read_shard(node_id, shard_id, &NetworkImpairment::default()).await {
        Ok((bytes, _)) => bytes,
        Err(_) => tokio::fs::read(&disk_path).await.map_err(|e| {
            ApiError::new(
                StatusCode::NOT_FOUND,
                format!("Shard {} on node {} not found on disk: {}", shard_id, node_id, e),
            )
        })?,
    };

    let clean_bytes: Vec<u8> = if let Some(orig) = original_bytes {
        if let Ok((shards, _)) = encode_rs84(&orig) {
            shards.get(shard_id).cloned().unwrap_or_default()
        } else {
            cached_clean.unwrap_or_default()
        }
    } else {
        cached_clean.unwrap_or_default()
    };

    let expected_blake3 = manifest
        .as_ref()
        .and_then(|m| m.shards.get(shard_id))
        .map(|s| s.blake3_hash.clone())
        .unwrap_or_else(|| hash_bytes(&clean_bytes));
    let actual_blake3 = hash_bytes(&disk_bytes);
    let is_corrupt = actual_blake3 != expected_blake3;

    let clean_text_slice = &clean_bytes[..clean_bytes.len().min(512)];
    let disk_text_slice = &disk_bytes[..disk_bytes.len().min(512)];
    let clean_text_preview = String::from_utf8_lossy(clean_text_slice).into_owned();
    let corrupted_text_preview = String::from_utf8_lossy(disk_text_slice).into_owned();

    let hex_len = disk_bytes.len().min(64).max(clean_bytes.len().min(64));
    let mut clean_hex_bytes = Vec::with_capacity(hex_len);
    let mut corrupted_hex_bytes = Vec::with_capacity(hex_len);
    let mut diff_indices = Vec::new();

    for idx in 0..hex_len {
        let cb = clean_bytes.get(idx).copied();
        let db = disk_bytes.get(idx).copied();
        clean_hex_bytes.push(
            cb.map(|b| format!("{:02X}", b))
                .unwrap_or_else(|| "--".to_string()),
        );
        corrupted_hex_bytes.push(
            db.map(|b| format!("{:02X}", b))
                .unwrap_or_else(|| "--".to_string()),
        );
        if cb != db {
            diff_indices.push(idx);
        }
    }

    Ok(Json(CorruptedShardPreviewResponse {
        node_id,
        shard_id,
        is_corrupt,
        file_path: disk_path.to_string_lossy().to_string(),
        size_bytes: disk_bytes.len(),
        expected_blake3,
        actual_blake3,
        clean_text_preview,
        corrupted_text_preview,
        clean_hex_bytes,
        corrupted_hex_bytes,
        diff_indices,
    }))
}

async fn handle_chaos_corrupt(
    State(app): State<AppState>,
    Json(payload): Json<CorruptRequest>,
) -> Result<Json<CorruptResponse>, ApiError> {
    {
        let state = app.inner.read().await;
        if state.manifest.is_none() {
            return Err(ApiError::new(
                StatusCode::BAD_REQUEST,
                "No file uploaded yet — upload a payload before running chaos simulation",
            ));
        }
    }

    let (health, _) = evaluate_mesh_health(&app).await;
    let mesh = app.inner.read().await.mesh.clone();
    let nodes = mesh.get_nodes().await;

    let node_id = match payload.node_id {
        Some(raw_id) => {
            if raw_id == 0 || raw_id > TOTAL_NODES {
                return Err(ApiError::new(
                    StatusCode::BAD_REQUEST,
                    format!("Invalid node_id {} (expected 1..={})", raw_id, TOTAL_NODES),
                ));
            }
            let shard_idx = raw_id - 1;
            let st = health
                .shard_states
                .get(shard_idx)
                .copied()
                .unwrap_or(ShardHealthState::Missing);
            let node_status = nodes
                .iter()
                .find(|n| n.node_id == raw_id)
                .map(|n| n.status.clone())
                .unwrap_or(NodeStatus::Offline);
            if node_status == NodeStatus::Offline || st == ShardHealthState::Offline {
                return Err(ApiError::new(
                    StatusCode::BAD_REQUEST,
                    format!("Cannot corrupt offline node {}", raw_id),
                ));
            }
            if node_status == NodeStatus::Degraded || st == ShardHealthState::Corrupted {
                return Err(ApiError::new(
                    StatusCode::BAD_REQUEST,
                    format!("Cannot corrupt already-corrupted node {}", raw_id),
                ));
            }
            raw_id
        }
        None => {
            let candidate = nodes
                .iter()
                .find(|n| {
                    let idx = n.node_id.saturating_sub(1);
                    n.status == NodeStatus::Online
                        && health.shard_states.get(idx).copied() == Some(ShardHealthState::Valid)
                })
                .ok_or_else(|| {
                    ApiError::new(
                        StatusCode::BAD_REQUEST,
                        "No healthy online node available to corrupt",
                    )
                })?;
            candidate.node_id
        }
    };
    let shard_id = node_id - 1;
    mesh.corrupt_node_shard(node_id, shard_id)
        .await
        .map_err(|e| ApiError::new(StatusCode::NOT_FOUND, e))?;

    mesh.mark_node_degraded(node_id)
        .await
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    // Mark shard as corrupt in manifest and persist
    let (data_dir, updated_manifest) = {
        let mut state = app.inner.write().await;
        state.reconstructed_bytes = None;
        state.reconstructed_blake3 = None;
        state.integrity_verified = None;
        if let Some(manifest) = &mut state.manifest {
            if shard_id < manifest.shards.len() {
                manifest.shards[shard_id].is_corrupt = true;
            }
        }
        (state.data_dir.clone(), state.manifest.clone())
    };
    if let Some(ref m) = updated_manifest {
        let _ = save_vault_manifest(&data_dir, m).await;
    }

    app.broadcast(TelemetryEvent::NodeStatusChanged {
        node_id,
        status: NodeStatus::Degraded,
        active_nodes: mesh.get_active_count().await,
    });

    app.broadcast(TelemetryEvent::Log {
        timestamp: get_iso_timestamp(),
        level: "ERROR".to_string(),
        code: "CHAOS_BIT_ROT".to_string(),
        message: format!(
            "Injected physical disk bit rot: XORed 16 bytes on node {} (shard {})",
            node_id, shard_id
        ),
    });

    Ok(Json(CorruptResponse {
        status: "success".to_string(),
        node_id,
        corrupted_shard_id: shard_id,
        message: "Physical disk shard bytes corrupted with bit rot".to_string(),
    }))
}

async fn handle_chaos_roulette(
    State(app): State<AppState>,
) -> Result<Json<RouletteResponse>, ApiError> {
    let mesh = {
        let state = app.inner.read().await;
        if state.manifest.is_none() {
            return Err(ApiError::new(
                StatusCode::BAD_REQUEST,
                "No file uploaded yet — upload a payload before running chaos simulation",
            ));
        }
        state.mesh.clone()
    };

    // 1. Kill 3 random online nodes
    let (killed, active) = mesh.kill_nodes(3, true, None).await;
    for node_id in &killed {
        app.broadcast(TelemetryEvent::NodeStatusChanged {
            node_id: *node_id,
            status: NodeStatus::Offline,
            active_nodes: active,
        });
    }

    // 2. Corrupt 1 surviving online node's shard on disk (total = 4 faults = exact RS(8,4) limit)
    let nodes = mesh.get_nodes().await;
    let mut corrupted_node_id: Option<usize> = None;

    if let Some(target_node) = nodes.iter().find(|n| n.status == NodeStatus::Online) {
        let nid = target_node.node_id;
        let sid = target_node.shard_id.unwrap_or(nid - 1);

        if mesh.corrupt_node_shard(nid, sid).await.is_ok() {
            let _ = mesh.mark_node_degraded(nid).await;
            corrupted_node_id = Some(nid);

            let (data_dir, updated_manifest) = {
                let mut state = app.inner.write().await;
                state.reconstructed_bytes = None;
                state.reconstructed_blake3 = None;
                state.integrity_verified = None;
                if let Some(manifest) = &mut state.manifest {
                    if sid < manifest.shards.len() {
                        manifest.shards[sid].is_corrupt = true;
                    }
                }
                (state.data_dir.clone(), state.manifest.clone())
            };
            if let Some(ref m) = updated_manifest {
                let _ = save_vault_manifest(&data_dir, m).await;
            }

            app.broadcast(TelemetryEvent::NodeStatusChanged {
                node_id: nid,
                status: NodeStatus::Degraded,
                active_nodes: active,
            });
        }
    }

    // 3. Set packet loss to 35%
    {
        let mut state = app.inner.write().await;
        state.impairment.packet_loss_pct = 35.0;
    }

    let valid_surviving = active.saturating_sub(if corrupted_node_id.is_some() { 1 } else { 0 });

    app.broadcast(TelemetryEvent::RedundancyDegraded {
        surviving_shards: valid_surviving,
        required_shards: DATA_SHARDS,
    });

    app.broadcast(TelemetryEvent::Log {
        timestamp: get_iso_timestamp(),
        level: "WARN".to_string(),
        code: "CHAOS_ROULETTE".to_string(),
        message: format!(
            "JUDGE CHAOS ROULETTE: Killed 3 random nodes ({:?}), corrupted node {:?} on disk, set packet loss to 35.0%. Surviving valid: {}/12",
            killed, corrupted_node_id, valid_surviving
        ),
    });

    let redundancy_level = if valid_surviving >= 8 {
        format!("Degraded ({}/12 surviving - Minimum 8 required)", valid_surviving)
    } else {
        format!("Critical Failure ({}/12 surviving - Redundancy Lost)", valid_surviving)
    };

    Ok(Json(RouletteResponse {
        status: "success".to_string(),
        killed_nodes: killed,
        corrupted_node_id,
        packet_loss_pct: 35.0,
        active_nodes: active,
        redundancy_level,
    }))
}

async fn handle_chaos_network(
    State(app): State<AppState>,
    Json(payload): Json<NetworkRequest>,
) -> Json<NetworkImpairment> {
    let impairment = NetworkImpairment {
        packet_loss_pct: payload.packet_loss_pct.clamp(0.0, 50.0),
        latency_ms: payload.latency_ms.clamp(0, 1000),
    };

    {
        let mut state = app.inner.write().await;
        state.impairment = impairment.clone();
    }

    app.broadcast(TelemetryEvent::Log {
        timestamp: get_iso_timestamp(),
        level: "INFO".to_string(),
        code: "NETWORK_IMPAIRMENT_UPDATED".to_string(),
        message: format!(
            "Network impairment set to {:.1}% packet loss, {}ms latency",
            impairment.packet_loss_pct, impairment.latency_ms
        ),
    });

    Json(impairment)
}

async fn handle_reconstruct(
    State(app): State<AppState>,
) -> Result<Json<ReconstructResponse>, ApiError> {
    let start = Instant::now();

    let (data_dir, manifest, impairment) = {
        let state = app.inner.read().await;
        let manifest = state
            .manifest
            .clone()
            .ok_or_else(|| ApiError::new(StatusCode::BAD_REQUEST, "No file uploaded yet"))?;
        (state.data_dir.clone(), manifest, state.impairment.clone())
    };

    let mut collected_shards: Vec<Option<Vec<u8>>> = vec![None; TOTAL_SHARDS];
    let mut surviving_shard_ids = Vec::new();
    let mut rejected_shards = Vec::new();
    let mut total_detection_ms = 0u128;

    // Read and verify shards across all 12 nodes
    for i in 0..TOTAL_SHARDS {
        let node_id = i + 1;
        let mesh = app.inner.read().await.mesh.clone();
        match mesh.read_shard(node_id, i, &impairment).await {
            Ok((bytes, droplet)) => {
                let expected_hash = &manifest.shards[i].blake3_hash;
                let det_start = Instant::now();
                let (matches, actual_hash) = verify_shard(&bytes, expected_hash);
                total_detection_ms += det_start.elapsed().as_millis();

                app.broadcast(TelemetryEvent::DropletProgress {
                    packet_loss_pct: droplet.packet_loss_pct,
                    sent_droplets: droplet.sent_droplets,
                    lost_droplets: droplet.lost_droplets,
                    received_droplets: droplet.received_droplets,
                    decoded: droplet.decoded,
                });

                if matches {
                    collected_shards[i] = Some(bytes);
                    surviving_shard_ids.push(i);
                } else {
                    rejected_shards.push(i);
                    app.broadcast(TelemetryEvent::CorruptedShardRejected {
                        node_id,
                        shard_id: i,
                        expected_hash: expected_hash.clone(),
                        actual_hash: actual_hash.clone(),
                    });
                    app.broadcast(TelemetryEvent::Log {
                        timestamp: get_iso_timestamp(),
                        level: "ERROR".to_string(),
                        code: "CORRUPTED_SHARD_REJECTED".to_string(),
                        message: format!(
                            "Node {} shard {} FAILED Blake3 hash verification (expected: {}, actual: {}). Shard discarded.",
                            node_id, i, &expected_hash[..8], &actual_hash[..8]
                        ),
                    });
                }
            }
            Err(_) => {
                // Node offline or missing
            }
        }
    }

    let surviving_count = surviving_shard_ids.len();
    if surviving_count < DATA_SHARDS {
        let (health, _) = evaluate_mesh_health(&app).await;
        let err_msg = format!(
            "RECONSTRUCTION IMPOSSIBLE: Only {}/12 valid shards available ({} offline, {} corrupted). RS(8,4) requires at least {} valid shards.",
            surviving_count, health.offline_shards, health.corrupted_shards, DATA_SHARDS
        );
        app.broadcast(TelemetryEvent::RedundancyDegraded {
            surviving_shards: surviving_count,
            required_shards: DATA_SHARDS,
        });
        app.broadcast(TelemetryEvent::Log {
            timestamp: get_iso_timestamp(),
            level: "ERROR".to_string(),
            code: "RECONSTRUCTION_IMPOSSIBLE".to_string(),
            message: err_msg.clone(),
        });
        return Err(
            ApiError::new(StatusCode::CONFLICT, err_msg)
                .with_shard_counts(surviving_count, DATA_SHARDS),
        );
    }

    app.broadcast(TelemetryEvent::ReconstructionStarted {
        surviving_shard_ids: surviving_shard_ids.clone(),
    });

    let recovered_bytes = reconstruct_and_regenerate(&mut collected_shards, manifest.original_size)
        .map_err(|e| {
            ApiError::new(
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("RS(8,4) reconstruction failed: {}", e),
            )
        })?;

    let reconstructed_blake3 = hash_bytes(&recovered_bytes);
    let matched = reconstructed_blake3 == manifest.original_blake3;
    let reconstruction_ms = start.elapsed().as_millis();
    let detection_ms = total_detection_ms.max(1);

    app.broadcast(TelemetryEvent::IntegrityVerified {
        original_blake3: manifest.original_blake3.clone(),
        reconstructed_blake3: reconstructed_blake3.clone(),
        matched,
        reconstruction_ms,
    });

    let benchmark_run = BenchmarkRun {
        run_id: app.inner.read().await.benchmarks.len() + 1,
        timestamp: get_iso_timestamp(),
        scenario: format!("RS(8,4) Recovery ({}/12 shards)", surviving_count),
        file_size_bytes: manifest.original_size,
        storage_overhead: 1.50,
        encode_ms: app.inner.read().await.last_encode_ms,
        detection_ms,
        reconstruction_ms,
        healing_ms: 0,
        packet_loss_pct: impairment.packet_loss_pct,
        bandwidth_efficiency: (manifest.original_size as f64
            / (surviving_count * manifest.shards[0].size_bytes) as f64)
            * 100.0,
        fault_tolerance: "4/12 nodes (33.3%)".to_string(),
        integrity_verified: matched,
    };

    app.broadcast(TelemetryEvent::MetricsUpdate {
        benchmark: benchmark_run.clone(),
    });

    app.broadcast(TelemetryEvent::Log {
        timestamp: get_iso_timestamp(),
        level: "INFO".to_string(),
        code: "INTEGRITY_VERIFIED".to_string(),
        message: format!(
            "RS(8,4) reconstruction complete in {}ms from {} shards. Blake3 match: {}",
            reconstruction_ms, surviving_count, matched
        ),
    });

    if matched {
        let _ = save_vault_bytes(&data_dir, "reconstructed.bin", &recovered_bytes).await;
    }

    {
        let mut state = app.inner.write().await;
        state.reconstructed_bytes = Some(recovered_bytes);
        state.reconstructed_blake3 = Some(reconstructed_blake3.clone());
        state.integrity_verified = Some(matched);
        state.last_reconstruction_ms = reconstruction_ms;
        state.cached_shards = collected_shards;
        state.benchmarks.push(benchmark_run);
    }

    Ok(Json(ReconstructResponse {
        status: "success".to_string(),
        surviving_shards: surviving_count,
        rejected_shards,
        original_blake3: manifest.original_blake3,
        reconstructed_blake3,
        matched,
        reconstruction_ms,
        can_download: matched,
    }))
}

async fn handle_heal(
    State(app): State<AppState>,
) -> Result<Json<HealResponse>, ApiError> {
    let start = Instant::now();

    let (data_dir, manifest, impairment) = {
        let state = app.inner.read().await;
        let manifest = state
            .manifest
            .clone()
            .ok_or_else(|| ApiError::new(StatusCode::BAD_REQUEST, "No file uploaded yet"))?;
        (state.data_dir.clone(), manifest, state.impairment.clone())
    };

    let (health, mut working_shards) = evaluate_mesh_health(&app).await;
    if !health.is_recoverable {
        let err_msg = format!(
            "SELF-HEALING IMPOSSIBLE: RS(8,4) threshold exceeded — only {}/12 valid shards ({} offline, {} corrupted). Minimum {} required. Use Reset to restore.",
            health.valid_shards, health.offline_shards, health.corrupted_shards, DATA_SHARDS
        );
        app.broadcast(TelemetryEvent::Log {
            timestamp: get_iso_timestamp(),
            level: "ERROR".to_string(),
            code: "HEALING_IMPOSSIBLE".to_string(),
            message: err_msg.clone(),
        });
        return Err(
            ApiError::new(StatusCode::CONFLICT, err_msg)
                .with_shard_counts(health.valid_shards, DATA_SHARDS),
        );
    }

    let mut missing_or_corrupt_nodes = Vec::new();
    let mut regenerated_shards = Vec::new();

    for (shard_id, st) in health.shard_states.iter().enumerate() {
        if *st != ShardHealthState::Valid {
            missing_or_corrupt_nodes.push(shard_id + 1);
            regenerated_shards.push(shard_id);
        }
    }

    if missing_or_corrupt_nodes.is_empty() {
        return Ok(Json(HealResponse {
            status: "success".to_string(),
            restored_nodes: Vec::new(),
            regenerated_shards: Vec::new(),
            healing_ms: 0,
            active_nodes: 12,
            redundancy_level: "Optimal (1.50x RS(8,4))".to_string(),
        }));
    }

    // 1. Transition nodes to Recovering
    app.inner
        .read()
        .await
        .mesh
        .set_nodes_recovering(&missing_or_corrupt_nodes)
        .await;

    for id in &missing_or_corrupt_nodes {
        app.broadcast(TelemetryEvent::NodeStatusChanged {
            node_id: *id,
            status: NodeStatus::Recovering,
            active_nodes: app.inner.read().await.mesh.get_active_count().await,
        });
    }

    // 2. Ensure all 12 shards are fully populated using reconstruct_and_regenerate
    let _ = reconstruct_and_regenerate(&mut working_shards, manifest.original_size).map_err(|e| {
        ApiError::new(
            StatusCode::CONFLICT,
            format!("Self-healing codec regeneration failed: {}", e),
        )
    })?;

    // 3. Write fresh, regenerated shards back to disk and verify write succeeded BEFORE reviving nodes
    for shard_id in &regenerated_shards {
        let node_id = shard_id + 1;
        let shard_data = working_shards[*shard_id].as_ref().ok_or_else(|| {
            ApiError::new(
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("Shard {} missing after regeneration", shard_id),
            )
        })?;

        app.inner
            .read()
            .await
            .mesh
            .write_shard(node_id, *shard_id, shard_data, &impairment)
            .await
            .map_err(|e| {
                ApiError::new(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    format!("Failed writing regenerated shard {} to node {}: {}", shard_id, node_id, e),
                )
            })?;

        app.broadcast(TelemetryEvent::ShardRegenerated {
            shard_id: *shard_id,
            target_node_id: node_id,
        });
    }

    // 4. ONLY AFTER disk writes succeed, revive recovered nodes to Online
    let active_nodes = app
        .inner
        .read()
        .await
        .mesh
        .revive_nodes(&missing_or_corrupt_nodes)
        .await;

    for id in &missing_or_corrupt_nodes {
        app.broadcast(TelemetryEvent::NodeStatusChanged {
            node_id: *id,
            status: NodeStatus::Online,
            active_nodes,
        });
    }

    let healing_ms = start.elapsed().as_millis();

    app.broadcast(TelemetryEvent::RedundancyRestored {
        active_nodes: 12,
        healing_ms,
    });

    app.broadcast(TelemetryEvent::Log {
        timestamp: get_iso_timestamp(),
        level: "INFO".to_string(),
        code: "REDUNDANCY_RESTORED".to_string(),
        message: format!(
            "Self-healing complete in {}ms. Regenerated {} shards. Network 12/12 restored.",
            healing_ms,
            regenerated_shards.len()
        ),
    });

    let updated_manifest = {
        let mut state = app.inner.write().await;
        state.last_healing_ms = healing_ms;
        state.cached_shards = working_shards;
        if let Some(m) = &mut state.manifest {
            for shard_id in &regenerated_shards {
                if *shard_id < m.shards.len() {
                    m.shards[*shard_id].is_corrupt = false;
                }
            }
        }
        state.manifest.clone()
    };
    if let Some(ref m) = updated_manifest {
        let _ = save_vault_manifest(&data_dir, m).await;
    }

    Ok(Json(HealResponse {
        status: "success".to_string(),
        restored_nodes: missing_or_corrupt_nodes,
        regenerated_shards,
        healing_ms,
        active_nodes: 12,
        redundancy_level: "Optimal (1.50x RS(8,4))".to_string(),
    }))
}

fn content_type_for_filename(filename: &str) -> &'static str {
    let lower = filename.to_lowercase();
    if lower.ends_with(".mp4") {
        "video/mp4"
    } else if lower.ends_with(".webm") {
        "video/webm"
    } else if lower.ends_with(".png") {
        "image/png"
    } else if lower.ends_with(".jpg") || lower.ends_with(".jpeg") {
        "image/jpeg"
    } else if lower.ends_with(".gif") {
        "image/gif"
    } else if lower.ends_with(".webp") {
        "image/webp"
    } else if lower.ends_with(".bmp") {
        "image/bmp"
    } else if lower.ends_with(".svg") {
        "image/svg+xml"
    } else if lower.ends_with(".txt") || lower.ends_with(".log") || lower.ends_with(".md") {
        "text/plain; charset=utf-8"
    } else if lower.ends_with(".json") {
        "application/json"
    } else if lower.ends_with(".csv") {
        "text/csv; charset=utf-8"
    } else {
        "application/octet-stream"
    }
}

async fn handle_download(
    State(app): State<AppState>,
    headers: axum::http::HeaderMap,
) -> Response {
    let is_middleman = headers
        .get(axum::http::header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer "))
        .and_then(|tok| db::decode_jwt(tok).ok())
        .map(|claims| claims.sub == db::MESH_USER_ID)
        .unwrap_or(false);

    let (reconstructed, manifest_opt, db_pool) = {
        let state = app.inner.read().await;
        (
            state.reconstructed_bytes.clone(),
            state.manifest.clone(),
            state.db.clone(),
        )
    };

    match (reconstructed, manifest_opt) {
        (Some(bytes), Some(manifest)) => {
            if is_middleman {
                let protected: Option<(i64, i64)> = sqlx::query_as(
                    "SELECT encrypted_client_side, in_locked_safe FROM vault_files WHERE file_id = ? LIMIT 1",
                )
                .bind(&manifest.file_id)
                .fetch_optional(&db_pool)
                .await
                .ok()
                .flatten();
                if matches!(protected, Some((enc, safe)) if enc != 0 || safe != 0) {
                    return ApiError::new(
                        StatusCode::FORBIDDEN,
                        "Zero-Trust Lock: Protected payload cannot be downloaded by Middleman Mesh",
                    )
                    .into_response();
                }
            }
            let content_type = content_type_for_filename(&manifest.filename);
            let filename = format!("attachment; filename=\"{}\"", manifest.filename);
            let resp_headers = [
                (header::CONTENT_TYPE, content_type),
                (header::CONTENT_DISPOSITION, &filename),
            ];
            (StatusCode::OK, resp_headers, bytes).into_response()
        }
        _ => ApiError::new(
            StatusCode::NOT_FOUND,
            "No verified reconstructed file available for download",
        )
        .into_response(),
    }
}

async fn handle_download_degraded(State(app): State<AppState>) -> Response {
    let (manifest, original_bytes, mesh) = {
        let state = app.inner.read().await;
        match &state.manifest {
            Some(m) => (m.clone(), state.original_bytes.clone(), state.mesh.clone()),
            None => {
                return ApiError::new(
                    StatusCode::NOT_FOUND,
                    "No active file uploaded to assemble degraded output",
                )
                .into_response();
            }
        }
    };

    let orig_bytes = original_bytes.unwrap_or_default();
    let is_text = is_textual_payload(&manifest.filename, &orig_bytes);
    let shard_len = manifest.shards.first().map(|s| s.size_bytes).unwrap_or(0);
    let zero_imp = NetworkImpairment::default();

    let mut degraded_bytes = Vec::with_capacity(manifest.original_size);

    for i in 0..DATA_SHARDS {
        let node_id = i + 1;
        let start_byte = (i * shard_len).min(manifest.original_size);
        let end_byte = ((i + 1) * shard_len).min(manifest.original_size);
        let expected_len = end_byte.saturating_sub(start_byte);
        if expected_len == 0 {
            continue;
        }

        match mesh.read_shard(node_id, i, &zero_imp).await {
            Ok((bytes, _)) => {
                // Use actual disk bytes as-is (including any bit-rot corruption)
                let slice = &bytes[..bytes.len().min(expected_len)];
                degraded_bytes.extend_from_slice(slice);
                if slice.len() < expected_len {
                    degraded_bytes.resize(degraded_bytes.len() + (expected_len - slice.len()), 0);
                }
            }
            Err(_) => {
                // Node offline: fill missing shard range
                if is_text {
                    let marker = format!(
                        "\n[<<< SHARD D{} LOST — NODE {:02} OFFLINE >>>]\n",
                        i, node_id
                    );
                    let mut filled = Vec::with_capacity(expected_len);
                    let m_bytes = marker.as_bytes();
                    let copy_len = m_bytes.len().min(expected_len);
                    filled.extend_from_slice(&m_bytes[..copy_len]);
                    if filled.len() < expected_len {
                        filled.resize(expected_len, b' ');
                    }
                    degraded_bytes.extend_from_slice(&filled);
                } else {
                    let mut filled = vec![0u8; expected_len];
                    // Preserve first 512 bytes of original header if D0 is missing so OS viewers can open it
                    if i == 0 && !orig_bytes.is_empty() {
                        let header_len = orig_bytes.len().min(512).min(expected_len);
                        filled[..header_len].copy_from_slice(&orig_bytes[..header_len]);
                    }
                    degraded_bytes.extend_from_slice(&filled);
                }
            }
        }
    }

    degraded_bytes.truncate(manifest.original_size);

    let content_type = content_type_for_filename(&manifest.filename);
    let disp = format!("attachment; filename=\"DEGRADED_{}\"", manifest.filename);
    let headers = [
        (header::CONTENT_TYPE, content_type),
        (header::CONTENT_DISPOSITION, &disp),
    ];
    (StatusCode::OK, headers, degraded_bytes).into_response()
}

async fn handle_benchmarks_export(State(app): State<AppState>) -> Response {
    let benchmarks = {
        let state = app.inner.read().await;
        state.benchmarks.clone()
    };

    let csv_content = export_benchmarks_csv(&benchmarks);
    let headers = [
        (header::CONTENT_TYPE, "text/csv"),
        (
            header::CONTENT_DISPOSITION,
            "attachment; filename=\"nighthawk_benchmarks.csv\"",
        ),
    ];
    (StatusCode::OK, headers, csv_content).into_response()
}

async fn handle_system_reset(State(app): State<AppState>) -> Json<GenericMessageResponse> {
    let data_dir = {
        let mut state = app.inner.write().await;
        let _ = state.mesh.wipe_all_storage().await;
        state.manifest = None;
        state.original_bytes = None;
        state.impairment = NetworkImpairment::default();
        state.reconstructed_bytes = None;
        state.reconstructed_blake3 = None;
        state.integrity_verified = None;
        state.cached_shards = vec![None; TOTAL_SHARDS];
        state.data_dir.clone()
    };
    wipe_vault(&data_dir).await;

    app.broadcast(TelemetryEvent::SystemReset);
    app.broadcast(TelemetryEvent::Log {
        timestamp: get_iso_timestamp(),
        level: "INFO".to_string(),
        code: "SYSTEM_RESET".to_string(),
        message: "Network reset to factory baseline: shards wiped, 12 nodes online, impairment cleared.".to_string(),
    });

    Json(GenericMessageResponse {
        status: "success".to_string(),
        message: "Storage mesh cleanly wiped and reset to factory baseline".to_string(),
    })
}

async fn handle_ws_telemetry(ws: WebSocketUpgrade, State(app): State<AppState>) -> Response {
    ws.on_upgrade(move |socket| handle_socket(socket, app))
}

async fn handle_socket(mut socket: WebSocket, app: AppState) {
    let mut rx = app.tx.subscribe();

    // Stream telemetry events to the connected client
    while let Ok(event) = rx.recv().await {
        if let Ok(json_str) = serde_json::to_string(&event) {
            if socket.send(Message::Text(json_str.into())).await.is_err() {
                break;
            }
        }
    }
}
