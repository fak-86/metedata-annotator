export type EventType =
  | 'serve'
  | 'receive'
  | 'dig'
  | 'set'
  | 'attack'
  | 'block'
  | 'freeball'
  | 'chance_receive';

export const ANNOTATION_SCHEMA_VERSION = 2;

export type EventRecord = {
  id: string;
  start_frame: number;
  end_frame: number;
  event: EventType;
  player: string;
  ball_type?: string;
  landing?: string;
  pass_quality?: string;
  blockers_count?: number | string;
  result: string;
  legacy?: {
    speed_kmh?: number | null;
    block_coverage?: string;
    weighted_blockers_count?: number;
  };
};

export type VideoInfo = {
  filePath: string;
  url: string;
  filename: string;
  fps: number;
  frameCount: number;
  width: number;
  height: number;
  timestamps: number[];
  sidecarPath: string;
  sidecarText: string | null;
};

export type Field = {
  key: string;
  label: string;
  type: 'text' | 'select';
  options?: (string | number)[];
};

const landingZones = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];
const landing = [...landingZones, 'out', 'unknown'];
const passResults = ['positive', 'negative', 'error'];

const blockers: (number | string)[] = [0, 1, 2, 3, 'unknown'];
const legacyBlockers = [...blockers, 0.5, 1.5, 2.5];

export const eventNames: Record<EventType, string> = {
  serve: '發球 Serve',
  receive: '接發 Receive',
  dig: '防守救球 Dig',
  set: '舉球 Set',
  attack: '攻擊 Attack',
  block: '攔網 Block',
  freeball: '第三球送過網 Free Ball',
  chance_receive: '接機會球 Chance Receive',
};

export const fields: Record<EventType, Field[]> = {
  serve: [
    { key: 'player', label: '球員', type: 'text' },
    {
      key: 'ball_type',
      label: '球種',
      type: 'select',
      options: ['power', 'float', 'unknown'],
    },
    { key: 'landing', label: '落點', type: 'select', options: landing },
    {
      key: 'result',
      label: '結果',
      type: 'select',
      options: ['ace', 'inplay', 'error'],
    },
  ],
  receive: [
    { key: 'player', label: '球員', type: 'text' },
    { key: 'landing', label: '落點', type: 'select', options: landing },
    {
      key: 'result',
      label: '結果',
      type: 'select',
      options: passResults,
    },
  ],
  dig: [
    { key: 'player', label: '球員', type: 'text' },
    { key: 'landing', label: '落點', type: 'select', options: landing },
    {
      key: 'result',
      label: '結果',
      type: 'select',
      options: ['success', 'error'],
    },
  ],
  set: [
    { key: 'player', label: '球員', type: 'text' },
    {
      key: 'pass_quality',
      label: '一傳品質',
      type: 'select',
      options: ['positive', 'negative'],
    },
    {
      key: 'ball_type',
      label: '球種',
      type: 'select',
      options: [
        'left',
        'right',
        'middle',
        'pipe',
        'second_ball_attack',
        'unknown',
      ],
    },
    {
      key: 'blockers_count',
      label: '攔網人數',
      type: 'select',
      options: blockers,
    },
    {
      key: 'result',
      label: '結果',
      type: 'select',
      options: ['success', 'error'],
    },
  ],
  attack: [
    { key: 'player', label: '球員', type: 'text' },
    {
      key: 'blockers_count',
      label: '攔網人數',
      type: 'select',
      options: blockers,
    },
    {
      key: 'ball_type',
      label: '球種',
      type: 'select',
      options: ['spike', 'feint', 'touch', 'unknown'],
    },
    {
      key: 'landing',
      label: '落點',
      type: 'select',
      options: [...landingZones, 'out', 'back', 'unknown'],
    },
    {
      key: 'result',
      label: '結果',
      type: 'select',
      options: ['score', 'inplay', 'blocked', 'error'],
    },
  ],
  block: [
    { key: 'player', label: '球員', type: 'text' },
    {
      key: 'ball_type',
      label: '球種',
      type: 'select',
      options: [
        'left',
        'right',
        'middle',
        'pipe',
        'second_ball_attack',
        'unknown',
      ],
    },
    {
      key: 'result',
      label: '結果',
      type: 'select',
      options: ['score', 'touch', 'notouch', 'error'],
    },
  ],
  freeball: [
    { key: 'player', label: '球員', type: 'text' },
    { key: 'landing', label: '落點', type: 'select', options: landing },
    {
      key: 'result',
      label: '結果',
      type: 'select',
      options: ['inplay', 'score', 'error'],
    },
  ],
  chance_receive: [
    { key: 'player', label: '球員', type: 'text' },
    { key: 'landing', label: '落點', type: 'select', options: landing },
    {
      key: 'result',
      label: '結果',
      type: 'select',
      options: passResults,
    },
  ],
};

export function validateEvent(record: Record<string, any>, lastFrame: number) {
  const errors: string[] = [];
  for (const key of ['start_frame', 'end_frame']) {
    const frame = Number(record[key]);
    if (!Number.isInteger(frame) || frame < 0 || frame > lastFrame)
      errors.push(
        `${key === 'start_frame' ? '起始' : '結束'}影格必須是影片範圍內的非負整數`,
      );
  }

  if (Number(record.start_frame) > Number(record.end_frame))
    errors.push('起始影格不可晚於結束影格');
  const eventFields = fields[record.event as EventType];
  if (!eventFields) return [...errors, '事件類型無效'];
  for (const field of eventFields) {
    const value = record[field.key];
    if (field.key === 'player' && !String(value ?? '').trim())
      errors.push('請填寫球員');
    else if (
      field.type === 'select' &&
      !field.options?.some(option => String(option) === String(value))
    )
      errors.push(`請選擇${field.label}`);
  }
  return errors;
}

export function validateDocument(
  document: any,
  max: number,
): { ok: true; events: EventRecord[] } | { ok: false; message: string } {
  if (
    !document ||
    typeof document !== 'object' ||
    !document.video ||
    typeof document.video !== 'object' ||
    !Array.isArray(document.events)
  )
    return { ok: false, message: '需要 video 物件和 events 陣列。' };
  const isLegacy = document.schema_version === undefined || document.schema_version === 1;
  if (!isLegacy && document.schema_version !== ANNOTATION_SCHEMA_VERSION)
    return { ok: false, message: '此版本的標註工具無法讀取該 JSON 格式版本。' };
  if (
    typeof document.video.filename !== 'string' ||
    !document.video.filename ||
    !Number.isFinite(document.video.fps) ||
    document.video.fps <= 0 ||
    !Number.isInteger(document.video.frame_count) ||
    document.video.frame_count <= 0
  )
    return {
      ok: false,
      message: 'video.filename、正數 fps 和正整數 frame_count 必須符合格式。',
    };
  const events: EventRecord[] = [];
  const validBlockerCounts = isLegacy ? legacyBlockers : blockers;
  for (let i = 0; i < document.events.length; i++) {
    const event = document.events[i];
    const eventNumber = i + 1;
    if (
      !event ||
      typeof event !== 'object' ||
      !fields[event.event as EventType]
    )
      return {
        ok: false,
        message: `第 ${eventNumber} 筆事件的 event 類型無效。`,
      };
    if (
      typeof event.start_frame !== 'number' ||
      typeof event.end_frame !== 'number' ||
      !Number.isInteger(event.start_frame) ||
      !Number.isInteger(event.end_frame)
    )
      return {
        ok: false,
        message: `第 ${eventNumber} 筆事件的影格欄位必須是整數。`,
      };
    if (typeof event.player !== 'string')
      return {
        ok: false,
        message: `第 ${eventNumber} 筆事件的 player 必須是文字。`,
      };
    if (
      event.speed_kmh !== undefined &&
      event.speed_kmh !== null &&
      (typeof event.speed_kmh !== 'number' ||
        !Number.isFinite(event.speed_kmh) ||
        event.speed_kmh < 0)
    )
      return {
        ok: false,
        message: `第 ${eventNumber} 筆事件的 speed_kmh 必須是非負數或 null。`,
      };
    if (
      event.blockers_count !== undefined &&
      !validBlockerCounts.includes(event.blockers_count)
    )
      return {
        ok: false,
        message: `第 ${eventNumber} 筆事件的 blockers_count 必須是標準人數或 unknown。`,
      };
    const historicalCount = event.legacy?.weighted_blockers_count;
    if (
      historicalCount !== undefined &&
      (typeof historicalCount !== 'number' || !legacyBlockers.includes(historicalCount))
    )
      return {
        ok: false,
        message: `第 ${eventNumber} 筆事件的舊版加權攔網人數無效。`,
      };
    const { speed_kmh, block_coverage, ...normalizedEvent } = event;
    const legacy = { ...normalizedEvent.legacy };
    if (speed_kmh !== undefined) legacy.speed_kmh = speed_kmh;
    if (block_coverage !== undefined) legacy.block_coverage = block_coverage;
    if (
      isLegacy &&
      (event.event === 'set' || event.event === 'attack') &&
      typeof event.blockers_count === 'number'
    ) {
      // A weighted score cannot determine how many players attempted a block.
      legacy.weighted_blockers_count = event.blockers_count;
      normalizedEvent.blockers_count = 'unknown';
    }
    if (Object.keys(legacy).length > 0) normalizedEvent.legacy = legacy;
    if (event.event === 'receive' && event.result === 'perfect')
      normalizedEvent.result = 'positive';
    if (event.event === 'set' && event.pass_quality === 'perfect')
      normalizedEvent.pass_quality = 'positive';
    const errors = validateEvent(normalizedEvent, max);
    if (errors.length)
      return {
        ok: false,
        message: `第 ${i + 1} 筆事件資料無效：${errors.join('；')}`,
      };
    events.push({ ...normalizedEvent, id: crypto.randomUUID() });
  }
  return {
    ok: true,
    events: events.sort((a, b) => a.start_frame - b.start_frame),
  };
}
