<?php
/**
 * MasterStage Local Live-Render API (Phase 2B — localhost-only by default).
 *
 * Accepts shot CRUD, validated scene saves, .glb/.gltf prop uploads, and
 * headless Framefields renders via src/cli.ts. Strictly loopback-bound unless
 * MASTERSTAGE_ALLOW_REMOTE=1 is set behind an authenticated reverse proxy.
 */

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');

function ms_json(array $payload, int $status = 200): never {
    http_response_code($status);
    echo json_encode($payload, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
    exit;
}

$remoteAddr = (string)($_SERVER['REMOTE_ADDR'] ?? '');
$allowRemote = getenv('MASTERSTAGE_ALLOW_REMOTE') === '1';
if (!$allowRemote && !in_array($remoteAddr, ['127.0.0.1', '::1', ''], true)) {
    ms_json(['error' => 'Local API restricted to loopback (127.0.0.1).'], 403);
}

$repoRoot = dirname(__DIR__);
$shotsDir = getenv('MASTERSTAGE_SHOTS_DIR') ?: ($repoRoot . '/shots');
$nodeBin = getenv('MASTERSTAGE_NODE_BIN') ?: 'node';
$cliPath = $repoRoot . '/src/cli.ts';

if (!is_dir($shotsDir) && !@mkdir($shotsDir, 0775, true)) {
    ms_json(['error' => 'Failed to create shots directory.'], 500);
}
$shotsReal = realpath($shotsDir);
if ($shotsReal === false) {
    ms_json(['error' => 'Shots directory is inaccessible.'], 500);
}

function ms_valid_shot_id(string $id): bool {
    return (bool)preg_match('/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/', $id);
}

function ms_shot_dir(string $shotsReal, string $id): string {
    if (!ms_valid_shot_id($id)) {
        ms_json(['error' => 'Invalid shot ID. Use letters, digits, dot, underscore, or hyphen.'], 400);
    }
    return $shotsReal . DIRECTORY_SEPARATOR . $id;
}

function ms_run_cli(string $nodeBin, string $cliPath, array $args): array {
    $cmd = array_merge([$nodeBin, $cliPath], $args);
    $desc = [
        0 => ['pipe', 'r'],
        1 => ['pipe', 'w'],
        2 => ['pipe', 'w'],
    ];
    $proc = proc_open($cmd, $desc, $pipes, dirname($cliPath, 2));
    if (!is_resource($proc)) {
        return ['code' => 1, 'stdout' => '', 'stderr' => 'Failed to start Node process.'];
    }
    fclose($pipes[0]);
    $stdout = (string)stream_get_contents($pipes[1]);
    $stderr = (string)stream_get_contents($pipes[2]);
    fclose($pipes[1]);
    fclose($pipes[2]);
    $code = proc_close($proc);
    return ['code' => $code, 'stdout' => trim($stdout), 'stderr' => trim($stderr)];
}

function ms_collect_artifacts(string $shotDir, string $id): array {
    $names = [
        'start.png',
        'end.png',
        'mask.png',
        'depth.png',
        'end-mask.png',
        'end-depth.png',
        'grid.png',
        'preview.mp4',
        'scene.glb',
        'prompt.json',
    ];
    $out = [];
    foreach ($names as $name) {
        if (is_file($shotDir . DIRECTORY_SEPARATOR . $name)) {
            $out[$name] = '/shots/' . rawurlencode($id) . '/' . rawurlencode($name);
        }
    }
    return $out;
}

function ms_validate_and_save_scene(string $nodeBin, string $cliPath, string $shotDir, mixed $scene): array {
    if (!is_dir($shotDir) && !@mkdir($shotDir, 0775, true)) {
        return ['ok' => false, 'status' => 500, 'error' => 'Failed to create shot directory.'];
    }
    $encoded = json_encode($scene, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
    if ($encoded === false) {
        return ['ok' => false, 'status' => 400, 'error' => 'Could not encode scene JSON.'];
    }
    $tmpPath = $shotDir . DIRECTORY_SEPARATOR . '.scene.tmp-' . bin2hex(random_bytes(6)) . '.json';
    file_put_contents($tmpPath, $encoded . "\n");
    $res = ms_run_cli($nodeBin, $cliPath, ['validate', $tmpPath]);
    if ($res['code'] !== 0) {
        @unlink($tmpPath);
        return [
            'ok' => false,
            'status' => 422,
            'error' => $res['stderr'] ?: $res['stdout'] ?: 'Scene validation failed.',
        ];
    }
    $scenePath = $shotDir . DIRECTORY_SEPARATOR . 'scene.json';
    if (!@rename($tmpPath, $scenePath)) {
        @unlink($tmpPath);
        return ['ok' => false, 'status' => 500, 'error' => 'Failed to save scene.json atomically.'];
    }
    return ['ok' => true, 'scenePath' => $scenePath];
}

function ms_read_json_body(): object {
    $raw = file_get_contents('php://input');
    if ($raw === false || trim($raw) === '') {
        return new stdClass();
    }
    $data = json_decode($raw, false);
    if (!is_object($data)) {
        ms_json(['error' => 'Request body must be a JSON object.'], 400);
    }
    return $data;
}

$action = (string)($_GET['action'] ?? '');
$method = strtoupper((string)($_SERVER['REQUEST_METHOD'] ?? 'GET'));

if ($action === 'list_shots') {
    $entries = @scandir($shotsReal) ?: [];
    $shots = [];
    foreach ($entries as $entry) {
        if ($entry === '.' || $entry === '..' || !ms_valid_shot_id($entry)) {
            continue;
        }
        $dir = $shotsReal . DIRECTORY_SEPARATOR . $entry;
        if (!is_dir($dir) || !is_file($dir . DIRECTORY_SEPARATOR . 'scene.json')) {
            continue;
        }
        $shots[] = [
            'id' => $entry,
            'hasStart' => is_file($dir . DIRECTORY_SEPARATOR . 'start.png'),
            'artifacts' => ms_collect_artifacts($dir, $entry),
        ];
    }
    if (empty($shots)) {
        $seedDir = $shotsReal . DIRECTORY_SEPARATOR . 'sh010';
        $seedRes = ms_run_cli($nodeBin, $cliPath, ['new', $seedDir . '/scene.json', '--preset', 'two-shot-dialogue', '--id', 'sh010']);
        if ($seedRes['code'] === 0) {
            $shots[] = [
                'id' => 'sh010',
                'hasStart' => false,
                'artifacts' => [],
            ];
        }
    }
    ms_json(['shots' => $shots]);
}

if ($action === 'get_shot') {
    $id = (string)($_GET['id'] ?? '');
    $dir = ms_shot_dir($shotsReal, $id);
    $scenePath = $dir . DIRECTORY_SEPARATOR . 'scene.json';
    if (!is_file($scenePath)) {
        ms_json(['error' => "Shot \"$id\" not found."], 404);
    }
    $scene = json_decode((string)file_get_contents($scenePath), false);
    $promptPath = $dir . DIRECTORY_SEPARATOR . 'prompt.json';
    $prompt = is_file($promptPath) ? json_decode((string)file_get_contents($promptPath), false) : null;
    ms_json([
        'id' => $id,
        'scene' => $scene,
        'prompt' => $prompt,
        'artifacts' => ms_collect_artifacts($dir, $id),
    ]);
}

if ($action === 'new_shot' && $method === 'POST') {
    $body = ms_read_json_body();
    $id = trim((string)($body->id ?? ''));
    $preset = trim((string)($body->preset ?? 'two-shot-dialogue'));
    $dir = ms_shot_dir($shotsReal, $id);
    $scenePath = $dir . DIRECTORY_SEPARATOR . 'scene.json';
    if (is_file($scenePath)) {
        ms_json(['error' => "Shot \"$id\" already exists."], 409);
    }
    $res = ms_run_cli($nodeBin, $cliPath, ['new', $scenePath, '--preset', $preset, '--id', $id]);
    if ($res['code'] !== 0) {
        ms_json(['error' => $res['stderr'] ?: $res['stdout'] ?: 'Failed to create shot.'], 400);
    }
    ms_json(['ok' => true, 'id' => $id]);
}

if ($action === 'save_shot' && $method === 'POST') {
    $id = (string)($_GET['id'] ?? '');
    $dir = ms_shot_dir($shotsReal, $id);
    $body = ms_read_json_body();
    $scene = property_exists($body, 'scene') ? $body->scene : $body;
    if (!is_object($scene)) {
        ms_json(['error' => 'Missing scene object payload.'], 400);
    }
    $saved = ms_validate_and_save_scene($nodeBin, $cliPath, $dir, $scene);
    if (!$saved['ok']) {
        ms_json(['error' => $saved['error']], (int)$saved['status']);
    }
    ms_json(['ok' => true, 'id' => $id]);
}

if ($action === 'render' && $method === 'POST') {
    $id = (string)($_GET['id'] ?? '');
    $dir = ms_shot_dir($shotsReal, $id);
    $body = ms_read_json_body();
    $scenePath = $dir . DIRECTORY_SEPARATOR . 'scene.json';
    if (property_exists($body, 'scene') && is_object($body->scene)) {
        $saved = ms_validate_and_save_scene($nodeBin, $cliPath, $dir, $body->scene);
        if (!$saved['ok']) {
            ms_json(['error' => $saved['error']], (int)$saved['status']);
        }
    } elseif (!is_file($scenePath)) {
        ms_json(['error' => "Shot \"$id\" not found."], 404);
    }

    $args = ['render', $scenePath, '--out', $dir];
    if (!empty($body->endPasses)) {
        $args[] = '--end-passes';
    }
    if (!empty($body->skipVideo)) {
        $args[] = '--skip-video';
    }
    if (!empty($body->skipGlb)) {
        $args[] = '--skip-glb';
    }
    $res = ms_run_cli($nodeBin, $cliPath, $args);
    if ($res['code'] !== 0) {
        ms_json([
            'error' => $res['stderr'] ?: $res['stdout'] ?: 'Render failed.',
            'log' => $res['stdout'],
        ], 500);
    }
    $promptPath = $dir . DIRECTORY_SEPARATOR . 'prompt.json';
    $prompt = is_file($promptPath) ? json_decode((string)file_get_contents($promptPath), false) : null;
    ms_json([
        'ok' => true,
        'id' => $id,
        'artifacts' => ms_collect_artifacts($dir, $id),
        'prompt' => $prompt,
        'log' => $res['stdout'],
    ]);
}

if ($action === 'upload_prop' && $method === 'POST') {
    $id = (string)($_GET['id'] ?? '');
    $dir = ms_shot_dir($shotsReal, $id);
    if (empty($_FILES['file']) || !is_array($_FILES['file'])) {
        ms_json(['error' => 'Missing multipart "file" upload.'], 400);
    }
    $file = $_FILES['file'];
    if (($file['error'] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_OK) {
        ms_json(['error' => 'File upload failed with error code ' . (int)$file['error']], 400);
    }
    $maxBytes = 50 * 1024 * 1024;
    if ((int)($file['size'] ?? 0) <= 0 || (int)$file['size'] > $maxBytes) {
        ms_json(['error' => 'Uploaded file must be between 1 byte and 50 MB.'], 400);
    }
    $origName = basename((string)($file['name'] ?? ''));
    $ext = strtolower(pathinfo($origName, PATHINFO_EXTENSION));
    if (!in_array($ext, ['glb', 'gltf'], true)) {
        ms_json(['error' => 'Only .glb and .gltf prop files are allowed.'], 400);
    }
    $safeName = preg_replace('/[^a-zA-Z0-9._-]/', '_', $origName);
    if ($safeName === null || $safeName === '' || $safeName[0] === '.') {
        $safeName = 'prop.' . $ext;
    }
    $propsDir = $dir . DIRECTORY_SEPARATOR . 'props';
    if (!is_dir($propsDir) && !@mkdir($propsDir, 0775, true)) {
        ms_json(['error' => 'Failed to create props directory.'], 500);
    }
    $dest = $propsDir . DIRECTORY_SEPARATOR . $safeName;
    if (!move_uploaded_file((string)$file['tmp_name'], $dest)) {
        ms_json(['error' => 'Failed to move uploaded prop file.'], 500);
    }
    ms_json([
        'ok' => true,
        'filename' => $safeName,
        'path' => realpath($dest) ?: $dest,
    ]);
}

ms_json(['error' => 'Unknown API action or method.'], 404);
