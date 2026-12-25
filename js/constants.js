// 球隊設定、球種參數、難度係數與球場常數

export const TEAMS = [
  {
    id: 'tw',
    code: 'TPE',
    name: '台灣猛虎',
    primary: '#1d4ed8',
    secondary: '#ef4444',
    accent: '#facc15',
    jersey: '#f8fafc',
    batters: [
      '#1 陳傑憲', '#2 林立', '#3 張育成', '#4 吉力吉撈',
      '#5 朱育賢', '#6 林安可', '#7 江坤宇', '#8 戴培峰', '#9 岳東華'
    ],
    pitcher: '#18 徐若熙'
  },
  {
    id: 'jp',
    code: 'JPN',
    name: '東京雷霆',
    primary: '#0f172a',
    secondary: '#dc2626',
    accent: '#38bdf8',
    jersey: '#f1f5f9',
    batters: [
      '#17 大谷翔平', '#51 鈴木一朗', '#55 村上宗隆', '#25 岡本和真',
      '#2 牧秀悟', '#7 吉田正尚', '#23 ヌートバー', '#10 甲斐拓也', '#6 源田壯亮'
    ],
    pitcher: '#18 山本由伸'
  },
  {
    id: 'us',
    code: 'USA',
    name: '紐約星條',
    primary: '#1e3a8a',
    secondary: '#b91c1c',
    accent: '#ffffff',
    jersey: '#e2e8f0',
    batters: [
      '#50 M. Betts', '#27 M. Trout', '#99 A. Judge', '#3 B. Harper',
      '#5 F. Freeman', '#28 N. Arenado', '#7 T. Turner', '#16 W. Smith', '#12 F. Lindor'
    ],
    pitcher: '#45 G. Cole'
  },
  {
    id: 'kr',
    code: 'KOR',
    name: '首爾旋風',
    primary: '#0369a1',
    secondary: '#e11d48',
    accent: '#38bdf8',
    jersey: '#f8fafc',
    batters: [
      '#51 李政厚', '#7 金河成', '#5 金倒永', '#37 朴健祐',
      '#52 朴炳鎬', '#25 梁義智', '#13 許敬民', '#47 羅成範', '#3 金慧成'
    ],
    pitcher: '#99 柳賢振'
  }
];

export const PITCH_TYPES = [
  {
    id: 'fastball',
    key: '1',
    name: '四縫線直球',
    short: '直球',
    minKmh: 147,
    maxKmh: 158,
    breakX: 0.04,    // 橫向變化量（相對好球帶寬度）
    breakY: -0.05,   // 輕微上竄感（減緩下墜）
    flightTime: 0.56, // 基礎飛行時間（秒）
    color: '#ef4444'
  },
  {
    id: 'slider',
    key: '2',
    name: '滑球',
    short: '滑球',
    minKmh: 132,
    maxKmh: 141,
    breakX: 0.52,
    breakY: 0.24,
    flightTime: 0.65,
    color: '#38bdf8'
  },
  {
    id: 'curve',
    key: '3',
    name: '曲球',
    short: '曲球',
    minKmh: 118,
    maxKmh: 128,
    breakX: 0.22,
    breakY: 0.68,
    flightTime: 0.74,
    color: '#a855f7'
  },
  {
    id: 'changeup',
    key: '4',
    name: '變速球',
    short: '變速',
    minKmh: 126,
    maxKmh: 135,
    breakX: -0.22,
    breakY: 0.36,
    flightTime: 0.72,
    color: '#22c55e'
  },
  {
    id: 'splitter',
    key: '5',
    name: '指叉球',
    short: '指叉',
    minKmh: 136,
    maxKmh: 145,
    breakX: 0.06,
    breakY: 0.64,
    flightTime: 0.63,
    color: '#f59e0b'
  }
];

export const DIFFICULTIES = {
  rookie: {
    label: '新手 Rookie',
    pitchSpeedMult: 0.86,     // 球飛較慢（時間較長）
    flightTimeMult: 1.18,
    breakMult: 0.72,
    aiSwingSkill: 0.42,
    aiPitchCornerProb: 0.25,
    sweetSpotScale: 1.25
  },
  pro: {
    label: '職業 Pro',
    pitchSpeedMult: 1.0,
    flightTimeMult: 1.0,
    breakMult: 1.0,
    aiSwingSkill: 0.64,
    aiPitchCornerProb: 0.52,
    sweetSpotScale: 1.0
  },
  legend: {
    label: '傳奇 Legend',
    pitchSpeedMult: 1.08,
    flightTimeMult: 0.88,
    breakMult: 1.25,
    aiSwingSkill: 0.80,
    aiPitchCornerProb: 0.74,
    sweetSpotScale: 0.84
  }
};

// 球場標準幾何參數（單位：公尺，本壘為 (0, 0)，+y 指向中外野，+x 指向右外野）
export const FIELD_GEOM = {
  baseDist: 27.43,        // 壘間距離 90 ft ≈ 27.43 m
  moundDist: 18.44,       // 投手板距離 60.5 ft ≈ 18.44 m
  fenceCorner: 101,       // 左右外野標竿距離 (~331 ft)
  fenceCenter: 123,       // 中外野全壘打牆 (~404 ft)
};

// 根據擊球方位角 (angleDeg: -45 左外野線 ~ +45 右外野線) 計算該方向全壘打牆距離（公尺）
export function getFenceDistance(angleDeg) {
  const rad = (Math.abs(angleDeg) / 45) * (Math.PI / 2);
  const t = Math.cos(rad); // 0° -> 1 (中外野), ±45° -> 0 (標竿)
  return FIELD_GEOM.fenceCorner + (FIELD_GEOM.fenceCenter - FIELD_GEOM.fenceCorner) * Math.pow(Math.max(0, t), 0.75);
}

// 9 位守備員標準站位（公尺座標 x, y）
export const DEFAULT_FIELDERS = [
  { pos: 'P',  x: 0,    y: 18.4, speed: 6.8 },
  { pos: 'C',  x: 0,    y: -1.8, speed: 6.4 },
  { pos: '1B', x: 21.5, y: 24.0, speed: 7.1 },
  { pos: '2B', x: 13.0, y: 40.5, speed: 7.7 },
  { pos: '3B', x: -21.5,y: 24.0, speed: 7.2 },
  { pos: 'SS', x: -13.0,y: 40.5, speed: 7.9 },
  { pos: 'LF', x: -46.0,y: 74.0, speed: 8.2 },
  { pos: 'CF', x: 0.0,  y: 86.0, speed: 8.6 },
  { pos: 'RF', x: 46.0, y: 74.0, speed: 8.2 }
];

// 模擬倍速選項與電視輔助判決常數
export const SIM_SPEEDS = [1, 2, 4];
export const CHALLENGE_QUOTA = 2;
export const CHALLENGE_REVIEW_DURATION = 3.2;
export const CHALLENGE_VERDICT_TIME = 2.3;
