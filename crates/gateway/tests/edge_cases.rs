use axum::{
    body::{to_bytes, Body},
    http::{Request, StatusCode},
    Router,
};
use chaos_crypto::hash_bytes;
use gateway::{build_router, create_app_state};
use serde_json::{json, Value};
use std::path::PathBuf;
use tower::ServiceExt;

fn temp_data_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "nighthawk_edge_test_{}_{}",
        name,
        uuid::Uuid::new_v4()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

async fn upload_payload(app: &Router, filename: &str, bytes: &[u8]) -> Value {
    let boundary = "----NighthawkTestBoundary";
    let mut body = Vec::new();
    body.extend_from_slice(
        format!(
            "--{}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{}\"\r\nContent-Type: application/octet-stream\r\n\r\n",
            boundary, filename
        )
        .as_bytes(),
    );
    body.extend_from_slice(bytes);
    body.extend_from_slice(format!("\r\n--{}--\r\n", boundary).as_bytes());

    let req = Request::builder()
        .method("POST")
        .uri("/api/upload")
        .header(
            "content-type",
            format!("multipart/form-data; boundary={}", boundary),
        )
        .body(Body::from(body))
        .unwrap();

    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let raw = to_bytes(res.into_body(), usize::MAX).await.unwrap();
    serde_json::from_slice(&raw).unwrap()
}

async fn post_json(app: &Router, uri: &str, payload: Value) -> (StatusCode, Value) {
    let req = Request::builder()
        .method("POST")
        .uri(uri)
        .header("content-type", "application/json")
        .body(Body::from(payload.to_string()))
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    let status = res.status();
    let raw = to_bytes(res.into_body(), usize::MAX).await.unwrap();
    let val = serde_json::from_slice(&raw).unwrap_or(Value::Null);
    (status, val)
}

async fn get_json(app: &Router, uri: &str) -> (StatusCode, Value) {
    let req = Request::builder()
        .method("GET")
        .uri(uri)
        .body(Body::empty())
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    let status = res.status();
    let raw = to_bytes(res.into_body(), usize::MAX).await.unwrap();
    let val = serde_json::from_slice(&raw).unwrap_or(Value::Null);
    (status, val)
}

#[tokio::test]
async fn test_1_four_nodes_killed_reconstructs_bit_exact() {
    let dir = temp_data_dir("four_killed");
    let state = create_app_state(dir.clone()).await;
    let app = build_router(state);

    let payload = vec![0x42u8; 16 * 1024];
    upload_payload(&app, "test1.bin", &payload).await;

    let (kill_status, _) = post_json(
        &app,
        "/api/chaos/kill",
        json!({ "count": 4, "random": false, "node_ids": [1, 2, 3, 4] }),
    )
    .await;
    assert_eq!(kill_status, StatusCode::OK);

    let (rec_status, rec_json) = post_json(&app, "/api/reconstruct", json!({})).await;
    assert_eq!(rec_status, StatusCode::OK);
    assert_eq!(rec_json["matched"], true);
    assert_eq!(rec_json["surviving_shards"], 8);

    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn test_2_five_nodes_killed_blocks_reconstruction() {
    let dir = temp_data_dir("five_killed");
    let state = create_app_state(dir.clone()).await;
    let app = build_router(state);

    let payload = vec![0xABu8; 16 * 1024];
    upload_payload(&app, "test2.bin", &payload).await;

    post_json(
        &app,
        "/api/chaos/kill",
        json!({ "count": 5, "random": false, "node_ids": [1, 2, 3, 4, 5] }),
    )
    .await;

    let (rec_status, rec_json) = post_json(&app, "/api/reconstruct", json!({})).await;
    assert_eq!(rec_status, StatusCode::CONFLICT);
    assert!(rec_json["error"]
        .as_str()
        .unwrap()
        .contains("RECONSTRUCTION IMPOSSIBLE"));
    assert_eq!(rec_json["valid_shards"], 7);

    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn test_3_four_killed_plus_one_corrupted_blocks_reconstruction() {
    let dir = temp_data_dir("four_killed_one_corrupt");
    let state = create_app_state(dir.clone()).await;
    let app = build_router(state);

    let payload = b"NIGHTHAWK-EDGE-CASE-3-PAYLOAD-DATA-".repeat(400);
    upload_payload(&app, "test3.txt", &payload).await;

    post_json(
        &app,
        "/api/chaos/kill",
        json!({ "count": 4, "random": false, "node_ids": [1, 2, 3, 4] }),
    )
    .await;
    let (cor_status, _) = post_json(&app, "/api/chaos/corrupt", json!({ "node_id": 5 })).await;
    assert_eq!(cor_status, StatusCode::OK);

    let (rec_status, rec_json) = post_json(&app, "/api/reconstruct", json!({})).await;
    assert_eq!(rec_status, StatusCode::CONFLICT);
    assert_eq!(rec_json["valid_shards"], 7);
    assert!(rec_json["error"]
        .as_str()
        .unwrap()
        .contains("RECONSTRUCTION IMPOSSIBLE"));

    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn test_4_three_killed_plus_one_corrupted_reconstructs_bit_exact() {
    let dir = temp_data_dir("three_killed_one_corrupt");
    let state = create_app_state(dir.clone()).await;
    let app = build_router(state);

    let payload = b"NIGHTHAWK-EDGE-CASE-4-SURVIVABLE-".repeat(400);
    upload_payload(&app, "test4.txt", &payload).await;

    post_json(
        &app,
        "/api/chaos/kill",
        json!({ "count": 3, "random": false, "node_ids": [1, 2, 3] }),
    )
    .await;
    let (cor_status, _) = post_json(&app, "/api/chaos/corrupt", json!({ "node_id": 4 })).await;
    assert_eq!(cor_status, StatusCode::OK);

    // Verify corrupting an already-offline node returns 400 Bad Request
    let (bad_cor_status, _) = post_json(&app, "/api/chaos/corrupt", json!({ "node_id": 1 })).await;
    assert_eq!(bad_cor_status, StatusCode::BAD_REQUEST);

    let (rec_status, rec_json) = post_json(&app, "/api/reconstruct", json!({})).await;
    assert_eq!(rec_status, StatusCode::OK);
    assert_eq!(rec_json["matched"], true);
    assert_eq!(rec_json["surviving_shards"], 8);
    assert_eq!(rec_json["rejected_shards"], json!([3]));

    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn test_5_four_parity_nodes_killed_zero_raw_data_loss_and_heals() {
    let dir = temp_data_dir("parity_killed");
    let state = create_app_state(dir.clone()).await;
    let app = build_router(state);

    let payload = b"PARITY-ONLY-FAILURE-CHECK-".repeat(300);
    upload_payload(&app, "test5.txt", &payload).await;

    post_json(
        &app,
        "/api/chaos/kill",
        json!({ "count": 4, "random": false, "node_ids": [9, 10, 11, 12] }),
    )
    .await;

    let (stages_status, stages_json) = get_json(&app, "/api/file/stages").await;
    assert_eq!(stages_status, StatusCode::OK);
    assert_eq!(stages_json["valid_shards"], 8);
    assert_eq!(stages_json["surviving_data_shards"], 8);
    assert_eq!(stages_json["surviving_parity_shards"], 0);
    assert_eq!(stages_json["raw_data_loss_pct"], 0.0);
    assert_eq!(stages_json["is_recoverable"], true);

    let (heal_status, heal_json) = post_json(&app, "/api/heal", json!({})).await;
    assert_eq!(heal_status, StatusCode::OK);
    assert_eq!(heal_json["active_nodes"], 12);

    let (_, health_after) = get_json(&app, "/api/mesh/health").await;
    assert_eq!(health_after["valid_shards"], 12);

    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn test_6_nondivisible_odd_size_13337_bytes_recovers_exact() {
    let dir = temp_data_dir("odd_13337");
    let state = create_app_state(dir.clone()).await;
    let app = build_router(state);

    let payload: Vec<u8> = (0..13_337).map(|i| ((i * 31 + 7) & 0xFF) as u8).collect();
    let expected_hash = hash_bytes(&payload);
    upload_payload(&app, "odd_13337.bin", &payload).await;

    post_json(
        &app,
        "/api/chaos/kill",
        json!({ "count": 4, "random": false, "node_ids": [2, 5, 8, 11] }),
    )
    .await;

    let (rec_status, rec_json) = post_json(&app, "/api/reconstruct", json!({})).await;
    assert_eq!(rec_status, StatusCode::OK);
    assert_eq!(rec_json["matched"], true);
    assert_eq!(rec_json["reconstructed_blake3"], expected_hash);

    let dl_req = Request::builder()
        .method("GET")
        .uri("/api/download")
        .body(Body::empty())
        .unwrap();
    let dl_res = app.clone().oneshot(dl_req).await.unwrap();
    assert_eq!(dl_res.status(), StatusCode::OK);
    let dl_bytes = to_bytes(dl_res.into_body(), usize::MAX).await.unwrap();
    assert_eq!(dl_bytes.len(), 13_337);
    assert_eq!(dl_bytes.as_ref(), payload.as_slice());

    let _ = std::fs::remove_dir_all(&dir);
}
