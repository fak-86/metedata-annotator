import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from 'react';
import CourtOverlay from './CourtOverlay';
import {
  ANNOTATION_SCHEMA_VERSION,
  eventNames,
  fields,
  EventType,
  EventRecord,
  VideoInfo,
  validateDocument,
  validateEvent,
} from './schema';

type CourtFrame = { frame_index: number; homography: number[][] | null };

declare global {
  interface Window {
    annotator: {
      chooseVideo: () => Promise<string | null>;
      chooseJson: () => Promise<string | null>;
      loadVideo: (p: string) => Promise<VideoInfo>;
      extractFrame: (p: string, t: number) => Promise<string>;
      detectCourt: (p: string, requestId: number) => Promise<CourtFrame[] | null>;
      onCourtFrames: (
        callback: (result: { requestId: number; frames: CourtFrame[] }) => void,
      ) => () => void;
      readJson: (p: string) => Promise<string>;
      saveJson: (
        p: string,
        s: string,
        m?: boolean,
      ) => Promise<{ saved: boolean; canceled?: boolean; path: string }>;
    };
  }
}

type Draft = Record<string, any>;
const timelineThumbSize = 14;
const eventGuidance: Partial<Record<EventType, string>> = {
  serve: '發球掛網失分時，落點選 unknown。',
  receive:
    '接發觸球，或做出明確接球手型但漏接時，記一筆。球穩定送到己方第 2 或第 5 格且舉球員有多種進攻選擇時，結果選 positive。',
  dig: '防守對方攻擊且實際觸球才記。落點選球員觸球時所在格。',
  set: '一傳品質依舉球前的接發或接球判定。攔網人數沿用對應攻擊。',
  attack: '每位針對這次攻擊做出攔網動作的對手算 1 人，未碰球也計入。',
  block: '每位做出封網動作的球員各記一筆，未碰球也記。',
};

const timeAtPointer = (timeline: HTMLInputElement, clientX: number, duration: number) => {
  const { left, width } = timeline.getBoundingClientRect();
  const offset = clientX - left - timelineThumbSize / 2;
  const fraction = offset / (width - timelineThumbSize);
  return Math.max(0, Math.min(1, fraction)) * duration;
};

const createDraft = (): Draft => ({
  start_frame: '',
  end_frame: '',
  event: 'serve',
  player: '',
});

const formatTime = (seconds: number) => {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainingSeconds = Math.floor(seconds % 60);
  const minutesAndSeconds = [minutes, remainingSeconds]
    .map(value => String(value).padStart(2, '0'))
    .join(':');

  return hours
    ? `${String(hours).padStart(2, '0')}:${minutesAndSeconds}`
    : minutesAndSeconds;
};

export default function App() {
  const [video, setVideo] = useState<VideoInfo | null>(null);
  const [events, setEvents] = useState<EventRecord[]>([]);

  const [draft, setDraft] = useState<Draft>(createDraft);
  const [editing, setEditing] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [busy, setBusy] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [frame, setFrame] = useState(0);
  const [still, setStill] = useState('');
  const [scrubTime, setScrubTime] = useState<number | null>(null);

  const [saved, setSaved] = useState(true);
  const [blocked, setBlocked] = useState(false);
  const [hidden, setHidden] = useState(false);

  const [gridEnabled, setGridEnabled] = useState(false);
  const [courtBusy, setCourtBusy] = useState(false);
  const [courtError, setCourtError] = useState('');
  const courtCache = useRef<{ frames: CourtFrame[]; processed: number }>({
    frames: [],
    processed: 0,
  });
  const courtView = useRef({ frame, gridEnabled });
  const [, refreshCourtView] = useReducer(revision => revision + 1, 0);

  const player = useRef<HTMLVideoElement>(null);
  const timeline = useRef<HTMLInputElement>(null);
  const scrubPointer = useRef<number | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const frameRequest = useRef(0);
  const courtRequest = useRef(0);
  const dirty = useRef(false);
  const current = useRef<VideoInfo | null>(null);

  const lastFrame = video ? video.frameCount - 1 : 0;
  const lastTimestamp = video?.timestamps[lastFrame] ?? 0;
  const displayedTime = scrubTime ?? video?.timestamps[frame] ?? 0;
  const timelineProgress = lastTimestamp ? (displayedTime / lastTimestamp) * 100 : 0;
  const ordered = useMemo(
    () => [...events].sort((a, b) => a.start_frame - b.start_frame),
    [events],
  );
  const eventFields = fields[draft.event as EventType];
  const guidance = eventGuidance[draft.event as EventType];
  const legacyWeightedCount = draft.legacy?.weighted_blockers_count;

  const findNearestFrame = useCallback(
    (timestamp: number) => {
      if (!video) return 0;
      let left = 0;
      let right = video.timestamps.length - 1;
      while (left < right) {
        const middle = (left + right) >> 1;
        if (video.timestamps[middle] < timestamp) left = middle + 1;
        else right = middle;
      }
      if (
        left &&
        Math.abs(video.timestamps[left - 1] - timestamp) <
          Math.abs(video.timestamps[left] - timestamp)
      )
        left--;
      return left;
    },
    [video],
  );

  const runCourtDetection = async (selectedVideo: VideoInfo) => {
    const request = ++courtRequest.current;
    courtCache.current = { frames: [], processed: 0 };
    setCourtError('');
    setCourtBusy(true);
    try {
      const result = await window.annotator.detectCourt(
        selectedVideo.filePath,
        request,
      );
      if (request !== courtRequest.current) return;
      if (!result) throw Error('場地辨識已中止。');
      if (result.length !== selectedVideo.frameCount)
        throw Error(
          `模組解出 ${result.length} 影格，播放器索引為 ${selectedVideo.frameCount} 影格；為避免格線錯位，已停用顯示。`,
        );
      courtCache.current = { frames: result, processed: result.length };
    } catch (e: any) {
      if (request === courtRequest.current) {
        courtCache.current = { frames: [], processed: 0 };
        setCourtError(`場地偵測失敗：${e?.message || '無法執行 court_keypoint'}`);
      }
    } finally {
      if (request === courtRequest.current) setCourtBusy(false);
    }
  };

  const toggleGrid = () => setGridEnabled(enabled => !enabled);

  const load = async () => {
    try {
      frameRequest.current++;
      setError('');
      const videoPath = await window.annotator.chooseVideo();
      if (!videoPath) return;
      setBusy(true);
      setNotice('正在建立影片影格索引…');
      const loadedVideo = await window.annotator.loadVideo(videoPath);
      frameRequest.current++;
      scrubPointer.current = null;
      setScrubTime(null);
      setVideo(loadedVideo);
      current.current = loadedVideo;
      setEvents([]);
      setDraft(createDraft());
      setEditing(null);
      setFrame(0);
      setStill('');
      setPlaying(false);
      setGridEnabled(false);
      setBlocked(false);
      dirty.current = false;
      setSaved(true);
      if (loadedVideo.sidecarText) {
        try {
          const parsed = validateDocument(
            JSON.parse(loadedVideo.sidecarText),
            loadedVideo.frameCount - 1,
          );
          if (!parsed.ok) {
            setBlocked(true);
            setError(
              `同名 JSON 格式錯誤，為避免覆寫，已暫停自動保存。${parsed.message}`,
            );
          } else {
            setEvents(parsed.events);
            setNotice(`已載入既有標註 ${parsed.events.length} 筆`);
          }
        } catch {
          setBlocked(true);
          setError('同名 JSON 無法解析，為避免覆寫，已暫停自動保存。');
        }
      }
      void runCourtDetection(loadedVideo);
    } catch (e: any) {
      setError(e?.message || '載入影片失敗');
    } finally {
      setBusy(false);
      setNotice('');
    }
  };

  const goToFrame = async (frameIndex: number) => {
    if (!video || frameIndex < 0 || frameIndex >= video.frameCount) return;
    setPlaying(false);
    player.current?.pause();
    const request = ++frameRequest.current;
    setFrame(frameIndex);
    try {
      const image = await window.annotator.extractFrame(
        video.filePath,
        video.timestamps[frameIndex],
      );
      if (request !== frameRequest.current) return;
      setStill(image);
      if (player.current)
        player.current.currentTime = video.timestamps[frameIndex];
    } catch (e: any) {
      if (request === frameRequest.current)
        setError(`逐格解碼失敗：${e?.message || ''}`);
    }
  };

  const seekToTime = useCallback((timestamp: number) => {
    if (!video || !player.current) return;
    const targetFrame = findNearestFrame(timestamp);
    frameRequest.current++;
    player.current.currentTime = video.timestamps[targetFrame];
    setFrame(targetFrame);
    setStill('');
  }, [findNearestFrame, video]);

  const cancelScrub = useCallback((pointerId: number) => {
    if (scrubPointer.current !== pointerId) return;
    scrubPointer.current = null;
    setScrubTime(null);
  }, []);

  useEffect(() => {
    const moveScrub = (e: PointerEvent) => {
      if (scrubPointer.current !== e.pointerId || !timeline.current) return;
      setScrubTime(timeAtPointer(timeline.current, e.clientX, lastTimestamp));
    };
    const endScrub = (e: PointerEvent) => {
      if (scrubPointer.current !== e.pointerId || !timeline.current) return;
      cancelScrub(e.pointerId);
      seekToTime(timeAtPointer(timeline.current, e.clientX, lastTimestamp));
    };
    const cancelPointer = (e: PointerEvent) => cancelScrub(e.pointerId);
    window.addEventListener('pointermove', moveScrub);
    window.addEventListener('pointerup', endScrub);
    window.addEventListener('pointercancel', cancelPointer);
    return () => {
      window.removeEventListener('pointermove', moveScrub);
      window.removeEventListener('pointerup', endScrub);
      window.removeEventListener('pointercancel', cancelPointer);
    };
  }, [cancelScrub, lastTimestamp, seekToTime]);

  const togglePlayback = async () => {
    if (!player.current) return;
    if (player.current.paused) {
      setStill('');
      try {
        await player.current.play();
        setPlaying(true);
      } catch (e: any) {
        setError(`無法播放：${e.message}`);
      }
    } else player.current.pause();
  };

  const updateDraftField = (k: string, v: any) =>
    setDraft(d => ({ ...d, [k]: v }));

  const updateEvents = (v: EventRecord[]) => {
    setEvents(v);
    dirty.current = true;
    setSaved(false);
    setBlocked(false);
  };

  const submit = () => {
    if (!video) return;
    const errs = validateEvent(draft, lastFrame);
    if (errs.length) {
      setError(errs.join('；'));
      return;
    }
    const e: EventRecord = {
      ...draft,
      id: editing || crypto.randomUUID(),
      start_frame: Number(draft.start_frame),
      end_frame: Number(draft.end_frame),
      event: draft.event,
      player: String(draft.player).trim(),
      result: String(draft.result),
    };
    if (e.blockers_count !== undefined && e.blockers_count !== 'unknown')
      e.blockers_count = Number(e.blockers_count);
    updateEvents(
      editing ? events.map(x => (x.id === editing ? e : x)) : [...events, e],
    );
    setDraft(createDraft());
    setEditing(null);
    setError('');
    setNotice(editing ? '事件已更新' : '事件已加入清單');
  };

  const edit = (e: EventRecord) => {
    setEditing(e.id);
    setDraft({
      ...e,
      start_frame: String(e.start_frame),
      end_frame: String(e.end_frame),
    });
    setError('');
  };

  const remove = (e: EventRecord) => {
    if (
      !window.confirm(
        `確定刪除 ${eventNames[e.event]}（${e.start_frame}–${e.end_frame}）？`,
      )
    )
      return;
    updateEvents(events.filter(x => x.id !== e.id));
    if (editing === e.id) {
      setEditing(null);
      setDraft(createDraft());
    }
  };

  const payload = () =>
    JSON.stringify(
      {
        schema_version: ANNOTATION_SCHEMA_VERSION,
        video: {
          filename: video!.filename,
          fps: video!.fps,
          frame_count: video!.frameCount,
        },
        events: ordered.map(({ id, ...e }) => e),
      },
      null,
      2,
    );

  const importFile = async () => {
    if (!video) return;
    try {
      const jsonPath = await window.annotator.chooseJson();
      if (!jsonPath) return;
      const document = validateDocument(
        JSON.parse(await window.annotator.readJson(jsonPath)),
        lastFrame,
      );
      if (!document.ok) throw Error(document.message);
      if (
        blocked &&
        !window.confirm(
          '同名 JSON 格式錯誤。匯入後的資料會在變更時取代該檔案，是否繼續？',
        )
      )
        return;
      updateEvents(document.events);
      setEditing(null);
      setDraft(createDraft());
      setError('');
      setNotice(`已匯入 ${document.events.length} 筆事件`);
    } catch (e: any) {
      setError(`匯入失敗：${e?.message || 'JSON 格式錯誤'}`);
    }
  };

  const exportFile = async () => {
    if (!video) return;
    try {
      const r = await window.annotator.saveJson(
        video.filePath,
        payload(),
        true,
      );
      if (r.saved) {
        dirty.current = false;
        setSaved(true);
        setNotice(`已匯出：${r.path}`);
      }
    } catch (e: any) {
      setError(`匯出失敗：${e?.message || '無法寫入 JSON'}`);
    }
  };

  useEffect(() => {
    if (!video || !dirty.current || blocked) return;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(async () => {
      const v = current.current;
      if (!v || !dirty.current) return;
      try {
        const r = await window.annotator.saveJson(v.filePath, payload(), false);
        if (r.saved) {
          dirty.current = false;
          setSaved(true);
          setNotice(`自動保存完成 · ${r.path}`);
        }
      } catch (e: any) {
        setError(`自動保存失敗：${e?.message || '無法寫入同名 JSON'}`);
      }
    }, 850);
    return () => window.clearTimeout(timer.current);
  }, [events, video, blocked]);

  const currentCourtFrame = courtError ? undefined : courtCache.current.frames[frame];
  const processedCourtFrames = courtCache.current.processed;
  useLayoutEffect(() => {
    courtView.current = { frame, gridEnabled };
    if (!gridEnabled || courtError) return;

    // A batch can arrive while React is rendering a different frame.
    const cache = courtCache.current;
    if (
      cache.frames[frame] !== currentCourtFrame ||
      (courtBusy && !currentCourtFrame && cache.processed !== processedCourtFrames)
    ) refreshCourtView();
  }, [frame, gridEnabled, courtBusy, courtError, currentCourtFrame, processedCourtFrames]);

  useEffect(
    () => window.annotator.onCourtFrames(({ requestId, frames }) => {
      if (requestId !== courtRequest.current) return;
      const loadedVideo = current.current;
      if (!loadedVideo) return;

      const cache = courtCache.current;
      const view = courtView.current;
      const previousFrame = cache.frames[view.frame];
      const previousProgress = cache.processed;
      for (const result of frames) {
        const index = result.frame_index;
        if (!Number.isInteger(index) || index < 0 || index >= loadedVideo.frameCount) continue;
        cache.frames[index] = result;
        cache.processed = Math.max(cache.processed, index + 1);
      }

      if (view.gridEnabled && (
        cache.frames[view.frame] !== previousFrame ||
        (!previousFrame && cache.processed !== previousProgress)
      )) refreshCourtView();
    }),
    [],
  );

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (
        e.code === 'Space' &&
        (!(e.target instanceof HTMLInputElement) || e.target === timeline.current) &&
        !(e.target instanceof HTMLSelectElement)
      ) {
        e.preventDefault();
        void togglePlayback();
      } else if (e.key === 'ArrowRight') void goToFrame(frame + 1);
      else if (e.key === 'ArrowLeft') void goToFrame(frame - 1);
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [frame, video, playing]);
  return (
    <div className="app">
      <header className="top">
        <div className="brand">
          <b>VN</b>
          <div>
            <strong>VOLLEY NOTES</strong>
            <span>排球影片手動標註</span>
          </div>
        </div>
        <div className="file">
          {video ? (
            <>
              <i /> <span title={video.filePath}>{video.filename}</span>
              <em className={saved ? '' : 'unsaved'}>
                {saved ? '已保存' : '尚未保存'}
              </em>
            </>
          ) : (
            <span>尚未載入影片</span>
          )}
        </div>
        <div className="actions">
          <button onClick={load} disabled={busy}>
            載入影片
          </button>
          <button onClick={importFile} disabled={!video}>
            匯入 JSON
          </button>
          <button className="primary" onClick={exportFile} disabled={!video}>
            匯出 JSON
          </button>
        </div>
      </header>
      <main className={`layout ${hidden ? 'hide-list' : ''}`}>
        {video && !hidden && (
          <aside className="list">
            <div className="head">
              <div>
                <small>ANNOTATIONS</small>
                <h2>
                  事件清單 <sup>{events.length}</sup>
                </h2>
              </div>
              <button className="fold" onClick={() => setHidden(true)}>
                ‹
              </button>
            </div>
            <div className="cards">
              {ordered.length ? (
                ordered.map((e, i) => (
                  <article
                    className={editing === e.id ? 'selected' : ''}
                    key={e.id}
                    onClick={() => edit(e)}
                  >
                    <div className="cardtitle">
                      <i className={e.event} />
                      <b>{eventNames[e.event]}</b>
                      <small>{String(i + 1).padStart(2, '0')}</small>
                    </div>
                    <p>
                      影格 {e.start_frame} <span>→</span> {e.end_frame}
                    </p>
                    <div className="cardbuttons">
                      <button
                        onClick={ev => {
                          ev.stopPropagation();
                          edit(e);
                        }}
                      >
                        編輯
                      </button>
                      <button
                        onClick={ev => {
                          ev.stopPropagation();
                          remove(e);
                        }}
                      >
                        刪除
                      </button>
                    </div>
                  </article>
                ))
              ) : (
                <div className="empty">
                  <b>還沒有事件</b>
                  <span>定位片段後，在右側完成一筆標註</span>
                </div>
              )}
            </div>
            <footer>依起始影格排序</footer>
          </aside>
        )}
        <section className="center">
          {video && hidden && (
            <button className="reopen" onClick={() => setHidden(false)}>
              › 事件清單
            </button>
          )}
          <div className="videotitle">
            <div>
              <small>VIDEO REVIEW</small>
              <h1>{video?.filename || '排球影片工作區'}</h1>
            </div>
            {video && (
              <div className="video-actions">
                <div className="meta">
                  {video.width}×{video.height}　
                  {video.frameCount.toLocaleString()} frames　
                  {video.fps.toFixed(3)} fps
                </div>
                <button
                  className={`grid-toggle ${gridEnabled ? 'active' : ''}`}
                  onClick={toggleGrid}
                  disabled={!video}
                >
                  <span>{gridEnabled ? '☑' : '□'}</span> 九宮格
                </button>
              </div>
            )}
          </div>
          <div className="screen">
            {video ? (
              <>
                <video
                  ref={player}
                  src={video.url}
                  onTimeUpdate={e => {
                    if (playing)
                      setFrame(findNearestFrame(e.currentTarget.currentTime));
                  }}
                  onPlay={() => setPlaying(true)}
                  onPause={() => setPlaying(false)}
                  onEnded={e => {
                    setPlaying(false);
                    setFrame(findNearestFrame(e.currentTarget.currentTime));
                  }}
                />
                {!playing && still && <img src={still} />}
                {gridEnabled && currentCourtFrame?.homography && (
                  <CourtOverlay
                    width={video.width}
                    height={video.height}
                    homography={currentCourtFrame.homography}
                  />
                )}
                <label>
                  {playing ? 'PLAY' : 'FRAME'}　
                  <b>{String(frame).padStart(6, '0')}</b>
                </label>
                {busy && (
                  <div className="loading">
                    <span className="spinner" />
                    讀取影片影格資料…
                  </div>
                )}
                {gridEnabled && courtError && (
                  <div className="court-status">{courtError}</div>
                )}
                {gridEnabled &&
                  courtBusy &&
                  !currentCourtFrame &&
                  !courtError && (
                    <div className="court-status">
                      <span className="spinner" />
                      正在等待此影格的場地辨識… {processedCourtFrames.toLocaleString()}/
                      {video.frameCount.toLocaleString()} 影格
                    </div>
                  )}
                {gridEnabled && currentCourtFrame?.homography === null && (
                  <div className="court-status">
                    此影格未偵測到足夠場地特徵
                  </div>
                )}
              </>
            ) : (
              <div className="welcome">
                <b className="playicon">▶</b>
                <h2>載入比賽影片</h2>
                <p>支援常見 MP4、MKV、MOV、AVI、WebM 格式</p>
                <button className="primary" onClick={load}>
                  選擇影片
                </button>
              </div>
            )}
          </div>
          {video && (
            <input
              ref={timeline}
              key={video.url}
              className="timeline"
              type="range"
              aria-label="影片播放進度"
              aria-valuetext={`${formatTime(displayedTime)} / ${formatTime(lastTimestamp)}`}
              min={0}
              max={lastTimestamp}
              step="any"
              value={displayedTime}
              style={{
                '--timeline-thumb-size': `${timelineThumbSize}px`,
                '--timeline-progress': `${timelineProgress}%`,
              } as React.CSSProperties}
              disabled={lastTimestamp === 0}
              onPointerDown={e => {
                if (e.button !== 0 || scrubPointer.current !== null) return;
                e.preventDefault();
                e.currentTarget.focus({ preventScroll: true });
                scrubPointer.current = e.pointerId;
                e.currentTarget.setPointerCapture(e.pointerId);
                setScrubTime(timeAtPointer(e.currentTarget, e.clientX, lastTimestamp));
              }}
              onLostPointerCapture={e => cancelScrub(e.pointerId)}
              onChange={e => {
                if (scrubPointer.current === null) seekToTime(e.currentTarget.valueAsNumber);
              }}
              onKeyDown={e => {
                const backward = e.key === 'ArrowLeft' || e.key === 'ArrowDown';
                const forward = e.key === 'ArrowRight' || e.key === 'ArrowUp';
                if (!backward && !forward) return;
                e.preventDefault();
                e.stopPropagation();
                if (scrubPointer.current !== null) return;
                const nextFrame = backward ? frame - 1 : frame + 1;
                if (nextFrame < 0 || nextFrame > lastFrame) return;
                seekToTime(video.timestamps[nextFrame]);
              }}
            />
          )}
          <div className="controls">
            <div>
              <button
                className="step"
                onClick={() => void goToFrame(frame - 1)}
                disabled={!video || frame === 0}
              >
                ‹
              </button>
              <button
                className="play"
                onClick={() => void togglePlayback()}
                disabled={!video}
              >
                {playing ? 'Ⅱ' : '▶'}
              </button>
              <button
                className="step"
                onClick={() => void goToFrame(frame + 1)}
                disabled={!video || frame >= lastFrame}
              >
                ›
              </button>
            </div>
            <p>
              FRAME <b>{frame.toLocaleString()}</b>
              <span>
                {formatTime(displayedTime)} / {formatTime(lastTimestamp)}
              </span>
            </p>
          </div>
          <div className="keys">
            <span>
              <kbd>←</kbd>
              <kbd>→</kbd> 逐格檢視
            </span>
            <span>
              <kbd>Space</kbd> 播放／暫停
            </span>
          </div>
        </section>
        <aside className="form">
          <div className="head">
            <div>
              <small>EVENT DETAILS</small>
              <h2>{editing ? '編輯事件' : '新增事件'}</h2>
            </div>
            {editing && (
              <button
                className="cancel"
                onClick={() => {
                  setEditing(null);
                  setDraft(createDraft());
                  setError('');
                }}
              >
                取消
              </button>
            )}
          </div>
          <div className="formbody">
            <div className="frames">
              {[
                ['start_frame', '起始影格', 'START'],
                ['end_frame', '結束影格', 'END'],
              ].map(([k, label, en]) => (
                <div className="field" key={k}>
                  <label>
                    {label} <small>{en}</small>
                  </label>
                  <div className="frameinput">
                    <input
                      type="number"
                      min="0"
                      max={lastFrame}
                      value={draft[k] ?? ''}
                      placeholder="0"
                      disabled={!video}
                      onChange={e => updateDraftField(k, e.target.value)}
                    />
                    <button
                      disabled={!video}
                      onClick={() => updateDraftField(k, String(frame))}
                    >
                      目前影格
                    </button>
                  </div>
                </div>
              ))}
            </div>
            <div className="field">
              <label htmlFor="event-type">事件類型</label>
              <select
                id="event-type"
                aria-describedby={guidance ? 'event-guidance' : undefined}
                disabled={!video}
                value={draft.event}
                onChange={e =>
                  setDraft({
                    start_frame: draft.start_frame,
                    end_frame: draft.end_frame,
                    event: e.target.value,
                    legacy: draft.legacy,
                  })
                }
              >
                {Object.entries(eventNames).map(([k, n]) => (
                  <option key={k} value={k}>
                    {n}
                  </option>
                ))}
              </select>
              {guidance && (
                <p className="field-hint" id="event-guidance">
                  {guidance}
                </p>
              )}
            </div>
            <div className="divider">事件專屬欄位</div>
            {eventFields.map(f => (
              <div className="field" key={f.key}>
                <label>{f.label}</label>
                {f.type === 'text' ? (
                  <input
                    disabled={!video}
                    value={draft[f.key] ?? ''}
                    placeholder="輸入球員姓名"
                    onChange={e => updateDraftField(f.key, e.target.value)}
                  />
                ) : (
                  <select
                    disabled={!video}
                    value={draft[f.key] ?? ''}
                    onChange={e => updateDraftField(f.key, e.target.value)}
                  >
                    <option value="">選擇{f.label}</option>
                    {f.options?.map(o => (
                      <option key={String(o)} value={String(o)}>
                        {String(o)}
                      </option>
                    ))}
                  </select>
                )}
                {f.key === 'blockers_count' && legacyWeightedCount !== undefined && (
                  <p className="field-hint">
                    舊版加權人數為 {legacyWeightedCount}，可依影片確認實際參與人數。
                  </p>
                )}
              </div>
            ))}
            <div className="spacer" />
            <button className="submit" disabled={!video} onClick={submit}>
              {editing ? '儲存修改' : '完成並加入清單'} <span>↗</span>
            </button>
            {error && (
              <div className="error">
                <b>需要處理</b>
                <span>{error}</span>
                <button onClick={() => setError('')}>×</button>
              </div>
            )}
            {notice && <div className="notice">{notice}</div>}
            <p className="hint">
              完成事件會自動保存至影片同名 JSON。未完成表單不會保存。
            </p>
          </div>
        </aside>
      </main>
    </div>
  );
}
