/**
 * 新安装、第一次打开时用的默认设置。
 * 打包进安装包的是这一份，不是某台电脑上已经改过的设置。
 * 手改这个对象即可。选项页末尾的按钮也会写回这里。
 * 必须是 JSON（不要注释、不要尾逗号），否则写回会停下来，避免盖掉手改。
 */
export const FACTORY_DEFAULTS = {
  "lang": "system",
  "themeMode": "system",
  "dropGlass": "list",
  "sideInset": {
    "light": {
      "l": 30,
      "r": 12
    },
    "dark": {
      "l": 36,
      "r": 12
    }
  },
  "sideWeight": "dim",
  "scrollbar": {
    "mode": "hidden",
    "near": true,
    "scroll": true,
    "scale": 5,
    "thin": 5,
    "grow": true,
    "leaveMs": 180,
    "scrollMs": 300
  },
  "zoom": 1.4,
  "panelFont": {
    "side": 1,
    "library": 1,
    "detail": 1,
    "grid": 1,
    "transport": 1,
    "status": 1
  },
  "libraryCols": [
    {
      "id": "title",
      "on": true
    },
    {
      "id": "meter",
      "on": true
    },
    {
      "id": "bpm",
      "on": true
    },
    {
      "id": "period",
      "on": true
    },
    {
      "id": "genre",
      "on": true
    },
    {
      "id": "key",
      "on": true
    },
    {
      "id": "progress",
      "on": true
    }
  ],
  "progressColor": {
    "raw": "",
    "wip": "",
    "polish": "",
    "done": ""
  },
  "font": "ui",
  "tplFont": "sans",
  "numeral": "han",
  "numeralJa": "arabic",
  "searchNotes": true,
  "followSel": "on",
  "scrubPick": true,
  "scrubEmpty": true,
  "selAnim": true,
  "pasteWarn": true,
  "bassAutofill": false,
  "chordAutofill": false,
  "sposobinAutofill": false,
  "undoLimit": 0,
  "undoPersist": 50,
  "figureStyle": "lenient",
  "step": {
    "coarseMs": 3000,
    "frameMode": "auto",
    "scrubOn": false,
    "scrubScope": "all",
    "scrubMs": 42,
    "scrubFps": 24,
    "scrubFrames": 1,
    "scrubPriority": "ms"
  },
  "versionClick": "pause",
  "waveMb": 64,
  "lyricsAuto": false,
  "desktopEnable": false,
  "desktop": {
    "size": 34,
    "opacity": 0.95,
    "color": "white",
    "next": true
  },
  "helpAuto": false,
  "safeMode": false,
  "fps": 24,
  "timePrimary": "bars",
  "timeSecondary": "timecode"
};
