<?php
/**
 * MasterStage Local Live-Render UI (Phase 2B — localhost-only by default).
 * Never expose without authentication (see deploy/nginx-masterstage.conf).
 */

$remoteAddr = (string)($_SERVER['REMOTE_ADDR'] ?? '');
$allowRemote = getenv('MASTERSTAGE_ALLOW_REMOTE') === '1';
$isLoopback = in_array($remoteAddr, ['127.0.0.1', '::1', ''], true);

if (!$allowRemote && !$isLoopback) {
    http_response_code(403);
    header('Content-Type: text/plain; charset=utf-8');
    exit('MasterStage local UI is restricted to localhost (127.0.0.1).');
}

header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');
?>
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>MasterStage // Local Framefields Live-Render UI</title>
  <link rel="icon" type="image/png" href="/assets/img/masterstage_logo.png" />
  <link rel="stylesheet" href="style.css" />
</head>
<body class="ms-standalone">
  <div id="ms-root"></div>
  <script type="module" src="app.js"></script>
</body>
</html>
