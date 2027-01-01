<?php
/**
 * Router for PHP built-in server:
 *   PHP_CLI_SERVER_WORKERS=4 php -S 127.0.0.1:8085 -t web web/router.php
 *
 * Serves /src/schema.js and /src/prompt-compiler.js directly from repo src/
 * (zero duplicate files), and /shots/<shotId>/<file> safely from the shots dir.
 */

$uriPath = rawurldecode((string)parse_url((string)($_SERVER['REQUEST_URI'] ?? '/'), PHP_URL_PATH));
$repoRoot = dirname(__DIR__);

// Block directory traversal anywhere in URL
if (str_contains($uriPath, "\0") || preg_match('#(^|/)\.\.(/|$)#', $uriPath)) {
    http_response_code(403);
    header('Content-Type: text/plain; charset=utf-8');
    echo 'Forbidden';
    exit;
}

// Serve browser-safe core modules directly from src/
if ($uriPath === '/src/schema.js' || $uriPath === '/src/prompt-compiler.js') {
    $filePath = $repoRoot . $uriPath;
    if (!is_file($filePath)) {
        http_response_code(404);
        echo 'Not found';
        exit;
    }
    header('Content-Type: text/javascript; charset=utf-8');
    header('Cache-Control: no-cache');
    readfile($filePath);
    exit;
}

// Serve branding assets from assets/img/ safely
if (str_starts_with($uriPath, '/assets/img/')) {
    $imgBase = realpath($repoRoot . '/assets/img');
    if ($imgBase === false || !is_dir($imgBase)) {
        http_response_code(404);
        echo 'Not found';
        exit;
    }
    $rel = substr($uriPath, strlen('/assets/img/'));
    $candidate = realpath($imgBase . DIRECTORY_SEPARATOR . $rel);
    $prefix = rtrim($imgBase, DIRECTORY_SEPARATOR) . DIRECTORY_SEPARATOR;
    if ($candidate === false || !str_starts_with($candidate, $prefix) || !is_file($candidate)) {
        http_response_code(404);
        echo 'Not found';
        exit;
    }
    $ext = strtolower(pathinfo($candidate, PATHINFO_EXTENSION));
    $imgMime = [
        'png' => 'image/png',
        'jpg' => 'image/jpeg',
        'jpeg' => 'image/jpeg',
        'webp' => 'image/webp',
    ];
    header('Content-Type: ' . ($imgMime[$ext] ?? 'application/octet-stream'));
    header('Cache-Control: public, max-age=86400');
    header('Content-Length: ' . filesize($candidate));
    readfile($candidate);
    exit;
}

// Serve rendered shot artifacts from MASTERSTAGE_SHOTS_DIR (default: repoRoot/shots)
if (str_starts_with($uriPath, '/shots/')) {
    $shotsBase = getenv('MASTERSTAGE_SHOTS_DIR') ?: ($repoRoot . '/shots');
    $realBase = realpath($shotsBase);
    if ($realBase === false || !is_dir($realBase)) {
        http_response_code(404);
        echo 'Not found';
        exit;
    }
    $rel = substr($uriPath, strlen('/shots/'));
    $candidate = realpath($realBase . DIRECTORY_SEPARATOR . $rel);
    $prefix = rtrim($realBase, DIRECTORY_SEPARATOR) . DIRECTORY_SEPARATOR;
    if ($candidate === false || !str_starts_with($candidate, $prefix) || !is_file($candidate)) {
        http_response_code(404);
        echo 'Not found';
        exit;
    }
    $ext = strtolower(pathinfo($candidate, PATHINFO_EXTENSION));
    $mimeMap = [
        'png' => 'image/png',
        'jpg' => 'image/jpeg',
        'jpeg' => 'image/jpeg',
        'webp' => 'image/webp',
        'mp4' => 'video/mp4',
        'glb' => 'model/gltf-binary',
        'gltf' => 'model/gltf+json',
        'json' => 'application/json; charset=utf-8',
    ];
    header('Content-Type: ' . ($mimeMap[$ext] ?? 'application/octet-stream'));
    header('Cache-Control: no-store');
    header('Content-Length: ' . filesize($candidate));
    readfile($candidate);
    exit;
}

// Let PHP built-in server handle static assets and scripts under web/
if ($uriPath === '/') {
    require __DIR__ . '/index.php';
    exit;
}
return false;
