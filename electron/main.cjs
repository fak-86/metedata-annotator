const {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  protocol,
} = require('electron');
const { spawn, execFile } = require('node:child_process');
const { createReadStream } = require('node:fs');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { Readable } = require('node:stream');
const { promisify } = require('node:util');
const execFileAsync = promisify(execFile);

let win;
const videoTokens = new Map();
const videoTypes = {
  '.avi': 'video/x-msvideo',
  '.m4v': 'video/mp4',
  '.mkv': 'video/x-matroska',
  '.mov': 'video/quicktime',
  '.mp4': 'video/mp4',
  '.mpeg': 'video/mpeg',
  '.mpg': 'video/mpeg',
  '.webm': 'video/webm',
};

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'local-video',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      corsEnabled: true,
    },
  },
]);

function bin(name) {
  if (app.isPackaged)
    return path.join(process.resourcesPath, 'bin', `${name}.exe`);
  try {
    return name === 'ffmpeg'
      ? require('ffmpeg-static')
      : require('ffprobe-static').path;
  } catch {
    return `${name}.exe`;
  }
}

function createWindow() {
  win = new BrowserWindow({
    width: 1500,
    height: 940,
    minWidth: 1080,
    minHeight: 700,
    backgroundColor: '#101419',
    title: '排球影片標註工具',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  const builtPage = path.join(__dirname, '..', 'dist', 'index.html');
  if (app.isPackaged) win.loadFile(builtPage);
  else
    win.loadURL('http://127.0.0.1:5173').catch(() => win.loadFile(builtPage));
}

async function serveVideo(request) {
  const token = new URL(request.url).pathname.slice(1);
  const file = videoTokens.get(token);
  if (!file) return new Response('影片已關閉', { status: 404 });

  const { size } = await fs.stat(file);
  const headers = {
    'Accept-Ranges': 'bytes',
    'Content-Type':
      videoTypes[path.extname(file).toLowerCase()] || 'application/octet-stream',
  };
  const range = request.headers.get('range');
  if (!range || request.method === 'HEAD') {
    headers['Content-Length'] = String(size);
    const body =
      request.method === 'HEAD' ? null : Readable.toWeb(createReadStream(file));
    return new Response(body, { headers });
  }

  const match = /^bytes=(\d*)-(\d*)$/i.exec(range);
  if (match && (match[1] || match[2])) {
    const [, first, last] = match;
    const start = first ? Number(first) : Math.max(0, size - Number(last));
    const end = first && last ? Math.min(Number(last), size - 1) : size - 1;
    if (start <= end) {
      headers['Content-Length'] = String(end - start + 1);
      headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
      const body = Readable.toWeb(createReadStream(file, { start, end }));
      return new Response(body, { status: 206, headers });
    }
  }

  headers['Content-Range'] = `bytes */${size}`;
  return new Response(null, { status: 416, headers });
}

app.whenReady().then(() => {
  protocol.handle('local-video', serveVideo);
  createWindow();
  app.on('activate', () => {
    if (!BrowserWindow.getAllWindows().length) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

ipcMain.handle('dialog:video', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: '選擇比賽影片',
    properties: ['openFile'],
    filters: [
      {
        name: '影片',
        extensions: ['mp4', 'mkv', 'mov', 'avi', 'webm', 'm4v', 'mpeg', 'mpg'],
      },
    ],
  });
  return r.canceled ? null : r.filePaths[0];
});

ipcMain.handle('dialog:json', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: '匯入標註 JSON',
    properties: ['openFile'],
    filters: [{ name: 'JSON', extensions: ['json'] }],
  });
  return r.canceled ? null : r.filePaths[0];
});

ipcMain.handle('video:load', async (_e, file) => {
  const fileStats = await fs.stat(file);
  if (!fileStats.isFile()) throw Error('選取的路徑不是檔案。');
  const { stdout } = await execFileAsync(
    bin('ffprobe'),
    [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_entries',
      'stream=avg_frame_rate,r_frame_rate,width,height',
      '-show_entries',
      'frame=best_effort_timestamp_time,pkt_pts_time',
      '-of',
      'json',
      file,
    ],
    { maxBuffer: 160 * 1024 * 1024, windowsHide: true },
  );
  const probe = JSON.parse(stdout);
  const stream = probe.streams?.[0];
  const frames = probe.frames || [];
  if (!stream || !frames.length)
    throw Error('找不到可用影片影格，請檢查格式或檔案是否損壞。');
  const timestamps = frames.map(f =>
    Number(f.best_effort_timestamp_time ?? f.pkt_pts_time),
  );
  if (timestamps.some(t => !Number.isFinite(t)))
    throw Error('影片影格時間戳缺漏，無法安全逐格標註。');
  if (timestamps.some((t, i) => i > 0 && t <= timestamps[i - 1]))
    throw Error('影片影格時間戳重複或順序錯誤，無法安全逐格標註。');
  const origin = timestamps[0];
  const relativeTimestamps = timestamps.map(t => t - origin);
  const rate =
    stream.avg_frame_rate && stream.avg_frame_rate !== '0/0'
      ? stream.avg_frame_rate
      : stream.r_frame_rate;
  const [numerator, denominator] = String(rate || '0/1')
    .split('/')
    .map(Number);
  const reportedFps = denominator ? numerator / denominator : 0;
  const estimatedFps =
    timestamps.length > 1
      ? (timestamps.length - 1) / (timestamps.at(-1) - timestamps[0])
      : 0;
  const fps = reportedFps > 0 ? reportedFps : estimatedFps;
  if (!Number.isFinite(fps) || fps <= 0)
    throw Error('影片缺少有效影格率資訊。');
  const sidecarPath = path.join(
    path.dirname(file),
    `${path.parse(file).name}.json`,
  );
  let sidecarText = null;
  try {
    sidecarText = await fs.readFile(sidecarPath, 'utf8');
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  const token = require('node:crypto').randomUUID();
  videoTokens.set(token, file);
  return {
    filePath: file,
    url: `local-video://media/${token}`,
    filename: path.basename(file),
    fps,
    frameCount: timestamps.length,
    width: stream.width,
    height: stream.height,
    timestamps: relativeTimestamps,
    sidecarPath,
    sidecarText,
  };
});

ipcMain.handle(
  'video:frame',
  async (_e, file, timestamp) =>
    new Promise((resolve, reject) => {
      if (!Number.isFinite(timestamp) || timestamp < 0)
        return reject(Error('影格時間無效。'));
      const child = spawn(
        bin('ffmpeg'),
        [
          '-hide_banner',
          '-loglevel',
          'error',
          '-ss',
          String(timestamp),
          '-i',
          file,
          '-map',
          '0:v:0',
          '-frames:v',
          '1',
          '-f',
          'image2pipe',
          '-vcodec',
          'mjpeg',
          '-q:v',
          '3',
          'pipe:1',
        ],
        { windowsHide: true },
      );
      const chunks = [];
      let stderr = '';
      child.stdout.on('data', chunk => chunks.push(chunk));
      child.stderr.on('data', chunk => (stderr += chunk.toString()));
      child.on('error', reject);
      child.on('close', code =>
        code === 0 && chunks.length
          ? resolve(
              `data:image/jpeg;base64,${Buffer.concat(chunks).toString('base64')}`,
            )
          : reject(Error(stderr.trim() || '無法解出指定影格。')),
      );
    }),
);

const courtJobs = new WeakMap();

ipcMain.handle('court:detect', async ({ sender }, file, requestId) => {
  courtJobs.get(sender)?.child?.kill();
  const job = { child: null };
  courtJobs.set(sender, job);
  const isCurrent = () => !sender.isDestroyed() && courtJobs.get(sender) === job;
  const stop = () => job.child?.kill();
  sender.once('destroyed', stop);

  try {
    return await detectCourt(file, job, isCurrent, frames => {
      if (isCurrent()) sender.send('court:frames', { requestId, frames });
    });
  } finally {
    sender.removeListener('destroyed', stop);
    if (courtJobs.get(sender) === job) courtJobs.delete(sender);
  }
});

async function detectCourt(file, job, isCurrent, onFrames) {
  const resourceRoot = app.isPackaged
      ? process.resourcesPath
      : path.join(__dirname, '..', 'resources'),
    moduleRoot =
      process.env.COURT_KEYPOINT_MODULE ||
      path.join(resourceRoot, 'court_keypoint_detection'),
    runtimeRoot = path.join(resourceRoot, 'court_runtime'),
    python =
      process.env.COURT_KEYPOINT_PYTHON ||
      path.join(runtimeRoot, 'python', 'python.exe'),
    sitePackages = path.join(runtimeRoot, 'site-packages'),
    entry = [
      'import json, site, sys, time',
      'site.addsitedir(sys.argv[3])',
      'sys.path.insert(0, sys.argv[4])',
      'import torch',
      'if torch.cuda.is_available():',
      '    torch.set_num_threads(1)',
      'from court_keypoint_detection import courtModule_entry',
      'frames = []',
      'last_sent = time.monotonic()',
      'def flush_frames():',
      '    global last_sent',
      '    if frames:',
      '        print("COURT_FRAMES " + json.dumps(frames, allow_nan=False), flush=True)',
      '        frames.clear()',
      '        last_sent = time.monotonic()',
      'def buffer_frame(record):',
      '    frames.append(record)',
      '    if time.monotonic() - last_sent >= 0.15:',
      '        flush_frames()',
      'try:',
      '    courtModule_entry(sys.argv[1], sys.argv[2], on_frame=buffer_frame)',
      'finally:',
      '    flush_frames()',
    ].join('\n');
  const checkpoint = path.join(
    moduleRoot,
    'src',
    'checkpoints',
    'rfdetr_courtKeypoint_2682ver',
    'checkpoint_best_total.pth',
  );
  if (!(await fs.stat(checkpoint).catch(() => null)))
    throw Error(`找不到 court_keypoint 模型檔：${checkpoint}`);
  const pythonExists = !!(await fs.stat(python).catch(() => null));
  if (!pythonExists) throw Error(`找不到內含 Python runtime：${python}`);
  if (!(await fs.stat(sitePackages).catch(() => null)))
    throw Error(`找不到內含 Python 套件：${sitePackages}`);
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'volley-court-')),
    output = path.join(temp, 'homographies.json');
  try {
    if (!isCurrent()) return null;

    const child = spawn(
      python,
      ['-c', entry, file, output, sitePackages, path.join(moduleRoot, 'src')],
      {
        cwd: moduleRoot,
        windowsHide: true,
        env: { ...process.env, PYTHONPATH: '', PYTHONHOME: '' },
      },
    );
    job.child = child;
    let stderr = '',
      pending = '';
    let processError;
    let batchError;
    const handleLine = line => {
      const prefix = 'COURT_FRAMES ';
      if (!line.startsWith(prefix) || !isCurrent()) return;
      try {
        onFrames(JSON.parse(line.slice(prefix.length)));
      } catch (error) {
        batchError = error;
        child.kill();
      }
    };
    child.stdout.on('data', chunk => {
      pending += chunk.toString();
      const lines = pending.split(/\r?\n/);
      pending = lines.pop() || '';
      lines.forEach(handleLine);
    });
    child.stderr.on('data', chunk => {
      stderr += chunk.toString();
      if (stderr.length > 12000) stderr = stderr.slice(-12000);
    });
    child.on('error', error => {
      processError = error;
    });
    const code = await new Promise(resolve => {
      child.once('close', resolve);
    });
    job.child = null;
    if (!isCurrent()) return null;
    if (processError)
      throw Error(`無法執行 court_keypoint Python：${processError.message}`);
    if (batchError) throw batchError;
    if (code !== 0)
      throw Error(stderr.trim() || `court_keypoint 推論失敗（結束碼 ${code}）。`);

    return JSON.parse(await fs.readFile(output, 'utf8'));
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }
}

ipcMain.handle('json:read', (_e, file) => fs.readFile(file, 'utf8'));

ipcMain.handle('json:save', async (_e, video, text, manual) => {
  const target = path.join(
    path.dirname(video),
    `${path.parse(video).name}.json`,
  );
  try {
    await fs.access(target);
    if (manual) {
      const r = await dialog.showMessageBox(win, {
        type: 'warning',
        buttons: ['取代檔案', '取消'],
        defaultId: 1,
        cancelId: 1,
        title: '確認取代',
        message: `要取代既有標註檔嗎？\n${target}`,
      });
      if (r.response !== 0)
        return { saved: false, canceled: true, path: target };
    }
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  const temp = `${target}.tmp`;
  await fs.writeFile(temp, text, 'utf8');
  await fs.rename(temp, target);
  return { saved: true, path: target };
});
