/**
 * Generates an animated pixel-art Marvel / Avengers: Doomsday SVG banner
 * with a live countdown to release (Dec 18, 2026 00:00 Asia/Dhaka, UTC+6).
 * Pure stateless SVG — zero Durable Object or SQLite usage.
 */

// Release target: December 18, 2026 00:00:00 Asia/Dhaka (UTC+6) = 2026-12-17T18:00:00Z
const DOOMSDAY_RELEASE_UTC_MS = Date.UTC(2026, 11, 17, 18, 0, 0);

export function formatReleaseCountdown(nowMs: number = Date.now()): {
  isLive: boolean;
  label: string;
  days: string;
  hours: string;
  mins: string;
} {
  const diff = DOOMSDAY_RELEASE_UTC_MS - nowMs;
  if (diff <= 0) {
    return {
      isLive: true,
      label: "DOOMSDAY IS HERE · DEC 18, 2026",
      days: "00",
      hours: "00",
      mins: "00",
    };
  }
  const totalMins = Math.floor(diff / 60_000);
  const d = Math.floor(totalMins / (60 * 24));
  const h = Math.floor((totalMins % (60 * 24)) / 60);
  const m = totalMins % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return {
    isLive: false,
    label: `COUNTDOWN · ${pad(d)}D ${pad(h)}H ${pad(m)}M TO RELEASE`,
    days: pad(d),
    hours: pad(h),
    mins: pad(m),
  };
}

export function renderDoomsdayBannerSvg(nowMs: number = Date.now()): string {
  const cd = formatReleaseCountdown(nowMs);
  const countdownText = cd.isLive
    ? `<text x="450" y="196" class="cd" fill="#4ade80">DOOMSDAY IS HERE · DEC 18</text>`
    : `<text x="450" y="196" class="cd" fill="#f0fdf4">${cd.days}<tspan fill="#4ade80">D</tspan> <tspan class="blink" fill="#4ade80">:</tspan> ${cd.hours}<tspan fill="#4ade80">H</tspan> <tspan class="blink" fill="#4ade80">:</tspan> ${cd.mins}<tspan fill="#4ade80">M</tspan></text>`;

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 900 265" width="900" height="265" role="img" aria-label="Avengers: Doomsday Countdown and Ticket Alert Bot">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#050b08"/>
      <stop offset="50%" stop-color="#0a1f14"/>
      <stop offset="100%" stop-color="#050a0d"/>
    </linearGradient>
    <linearGradient id="sweepGrad" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#22c55e" stop-opacity="0"/>
      <stop offset="50%" stop-color="#4ade80" stop-opacity="1"/>
      <stop offset="100%" stop-color="#22c55e" stop-opacity="0"/>
    </linearGradient>
    <filter id="glow" x="-20%" y="-20%" width="140%" height="140%">
      <feGaussianBlur stdDeviation="2.2" result="blur"/>
      <feMerge>
        <feMergeNode in="blur"/>
        <feMergeNode in="SourceGraphic"/>
      </feMerge>
    </filter>
    <style>
      .bin { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 11px; fill: #22c55e; }
      .title { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-weight: 800; letter-spacing: 2.5px; }
      .sub { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 11px; font-weight: 700; letter-spacing: 2px; }
      .tag { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 9px; font-weight: 700; letter-spacing: 1px; fill: #94a3b8; }
      .cd { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 20px; font-weight: 800; letter-spacing: 2px; }
      .px { shape-rendering: crispEdges; }
      @keyframes rain { 0% { transform: translateY(-20px); opacity: 0; } 18% { opacity: 0.28; } 82% { opacity: 0.28; } 100% { transform: translateY(275px); opacity: 0; } }
      @keyframes bobA { 0%, 100% { transform: translateY(0px); } 50% { transform: translateY(-4px); } }
      @keyframes bobB { 0%, 100% { transform: translateY(-3px); } 50% { transform: translateY(2px); } }
      @keyframes pulse { 0%, 100% { opacity: 0.65; } 50% { opacity: 1; } }
      @keyframes blink { 0%, 49% { opacity: 1; } 50%, 100% { opacity: 0.25; } }
      @keyframes scan { 0% { transform: translateX(-280px); } 100% { transform: translateX(960px); } }
      @keyframes zap { 0%, 78%, 100% { opacity: 0.2; } 84%, 92% { opacity: 1; } }
      .r1 { animation: rain 5.4s linear infinite; }
      .r2 { animation: rain 6.8s linear infinite 1.4s; }
      .r3 { animation: rain 6.0s linear infinite 2.8s; }
      .bob1 { animation: bobA 3.0s ease-in-out infinite; }
      .bob2 { animation: bobB 3.4s ease-in-out infinite; }
      .eye { animation: pulse 2.0s ease-in-out infinite; }
      .blink { animation: blink 1.1s steps(2, end) infinite; }
      .scan { animation: scan 3.4s linear infinite; }
      .zap { animation: zap 2.6s linear infinite; }
    </style>
  </defs>

  <!-- Background & Outer Pixel Border -->
  <rect width="900" height="265" rx="14" fill="url(#bg)"/>
  <rect x="2" y="2" width="896" height="261" rx="12" fill="none" stroke="#166534" stroke-width="2"/>

  <!-- Subtle Horizontal Scanlines -->
  <g stroke="#14532d" stroke-opacity="0.18" stroke-width="1">
    <line x1="0" y1="36" x2="900" y2="36"/>
    <line x1="0" y1="72" x2="900" y2="72"/>
    <line x1="0" y1="108" x2="900" y2="108"/>
    <line x1="0" y1="144" x2="900" y2="144"/>
    <line x1="0" y1="180" x2="900" y2="180"/>
    <line x1="0" y1="216" x2="900" y2="216"/>
  </g>

  <!-- Falling Binary ("DOOM" in ASCII binary) -->
  <g>
    <text x="28" y="0" class="bin r1">01000100</text>
    <text x="152" y="0" class="bin r2">01001111</text>
    <text x="268" y="0" class="bin r3">01001111</text>
    <text x="610" y="0" class="bin r1">01001101</text>
    <text x="725" y="0" class="bin r2">10110010</text>
    <text x="822" y="0" class="bin r3">01000100</text>
  </g>

  <!-- ================= LEFT SQUAD (3 CRISP PIXEL HEROES) ================= -->

  <!-- 1. DOCTOR DOOM (top-left) -->
  <g transform="translate(30, 32)">
    <g class="px bob1">
      <rect x="15" y="0" width="36" height="6" fill="#15803d"/>
      <rect x="9" y="6" width="48" height="6" fill="#16a34a"/>
      <rect x="3" y="12" width="60" height="42" fill="#15803d"/>
      <rect x="12" y="12" width="42" height="42" fill="#052e16"/>
      <rect x="18" y="18" width="30" height="33" fill="#cbd5e1"/>
      <rect x="18" y="24" width="30" height="3" fill="#64748b"/>
      <rect x="21" y="27" width="9" height="5" fill="#0f172a"/>
      <rect x="36" y="27" width="9" height="5" fill="#0f172a"/>
      <rect x="22" y="28" width="7" height="3" fill="#4ade80" filter="url(#glow)" class="eye"/>
      <rect x="37" y="28" width="7" height="3" fill="#4ade80" filter="url(#glow)" class="eye"/>
      <rect x="22" y="40" width="22" height="7" fill="#334155"/>
      <rect x="25" y="41" width="3" height="5" fill="#0f172a"/>
      <rect x="31" y="41" width="3" height="5" fill="#0f172a"/>
      <rect x="37" y="41" width="3" height="5" fill="#0f172a"/>
      <rect x="0" y="54" width="66" height="12" fill="#14532d"/>
      <rect x="9" y="56" width="8" height="7" fill="#facc15"/>
      <rect x="49" y="56" width="8" height="7" fill="#facc15"/>
    </g>
    <text x="33" y="80" text-anchor="middle" class="tag" fill="#4ade80">DOOM</text>
  </g>

  <!-- 2. IRON MAN (bottom-left) -->
  <g transform="translate(30, 146)">
    <g class="px bob2">
      <rect x="15" y="0" width="36" height="6" fill="#dc2626"/>
      <rect x="9" y="6" width="48" height="48" fill="#b91c1c"/>
      <rect x="15" y="12" width="36" height="36" fill="#facc15"/>
      <rect x="27" y="12" width="12" height="8" fill="#b91c1c"/>
      <rect x="18" y="26" width="11" height="5" fill="#0f172a"/>
      <rect x="37" y="26" width="11" height="5" fill="#0f172a"/>
      <rect x="19" y="27" width="9" height="3" fill="#38bdf8" filter="url(#glow)" class="eye"/>
      <rect x="38" y="27" width="9" height="3" fill="#38bdf8" filter="url(#glow)" class="eye"/>
      <rect x="24" y="40" width="18" height="3" fill="#92400e"/>
      <rect x="15" y="54" width="36" height="10" fill="#dc2626"/>
      <rect x="28" y="56" width="10" height="6" fill="#7dd3fc" filter="url(#glow)" class="eye"/>
    </g>
    <text x="33" y="79" text-anchor="middle" class="tag" fill="#fca5a5">IRON MAN</text>
  </g>

  <!-- 3. CAPTAIN AMERICA (mid-left) -->
  <g transform="translate(128, 90)">
    <g class="px bob1">
      <rect x="15" y="0" width="36" height="6" fill="#2563eb"/>
      <rect x="9" y="6" width="48" height="30" fill="#1d4ed8"/>
      <!-- White pixel "A" on helmet -->
      <rect x="30" y="9" width="6" height="3" fill="#f8fafc"/>
      <rect x="27" y="12" width="3" height="9" fill="#f8fafc"/>
      <rect x="36" y="12" width="3" height="9" fill="#f8fafc"/>
      <rect x="27" y="16" width="12" height="3" fill="#f8fafc"/>
      <!-- Face & Eyes -->
      <rect x="15" y="24" width="36" height="9" fill="#fed7aa"/>
      <rect x="21" y="26" width="6" height="4" fill="#0f172a"/>
      <rect x="39" y="26" width="6" height="4" fill="#0f172a"/>
      <rect x="15" y="33" width="36" height="15" fill="#fdba74"/>
      <rect x="24" y="42" width="18" height="3" fill="#9a3412"/>
      <!-- Iconic Vibranium Shield -->
      <rect x="12" y="48" width="42" height="22" fill="#dc2626"/>
      <rect x="17" y="51" width="32" height="16" fill="#f8fafc"/>
      <rect x="22" y="54" width="22" height="10" fill="#dc2626"/>
      <rect x="26" y="56" width="14" height="6" fill="#1d4ed8"/>
      <rect x="31" y="57" width="4" height="4" fill="#f8fafc"/>
    </g>
    <text x="33" y="84" text-anchor="middle" class="tag" fill="#93c5fd">CAP</text>
  </g>

  <!-- ================= RIGHT SQUAD (3 CRISP PIXEL HEROES) ================= -->

  <!-- 4. THOR (mid-right) -->
  <g transform="translate(706, 90)">
    <g class="px bob2">
      <!-- Winged Silver Helm -->
      <rect x="0" y="6" width="10" height="12" fill="#e2e8f0"/>
      <rect x="56" y="6" width="10" height="12" fill="#e2e8f0"/>
      <rect x="12" y="0" width="42" height="18" fill="#94a3b8"/>
      <rect x="18" y="3" width="30" height="6" fill="#cbd5e1"/>
      <!-- Golden Hair & Face -->
      <rect x="9" y="18" width="9" height="33" fill="#facc15"/>
      <rect x="48" y="18" width="9" height="33" fill="#facc15"/>
      <rect x="18" y="18" width="30" height="30" fill="#fed7aa"/>
      <!-- Glowing Lightning Eyes -->
      <rect x="22" y="26" width="7" height="4" fill="#38bdf8" filter="url(#glow)" class="eye"/>
      <rect x="37" y="26" width="7" height="4" fill="#38bdf8" filter="url(#glow)" class="eye"/>
      <rect x="21" y="38" width="24" height="9" fill="#eab308"/>
      <!-- Red Cape & Armor -->
      <rect x="6" y="48" width="54" height="18" fill="#334155"/>
      <rect x="6" y="48" width="10" height="18" fill="#dc2626"/>
      <rect x="50" y="48" width="10" height="18" fill="#dc2626"/>
      <rect x="21" y="52" width="7" height="7" fill="#cbd5e1"/>
      <rect x="38" y="52" width="7" height="7" fill="#cbd5e1"/>
      <!-- Crackling Pixel Lightning -->
      <rect x="58" y="24" width="6" height="4" fill="#7dd3fc" filter="url(#glow)" class="zap"/>
      <rect x="62" y="28" width="6" height="4" fill="#38bdf8" filter="url(#glow)" class="zap"/>
      <rect x="58" y="32" width="6" height="5" fill="#7dd3fc" filter="url(#glow)" class="zap"/>
    </g>
    <text x="33" y="82" text-anchor="middle" class="tag" fill="#7dd3fc">THOR</text>
  </g>

  <!-- 5. SPIDER-MAN (top-right) -->
  <g transform="translate(804, 32)">
    <g class="px bob1">
      <rect x="15" y="0" width="36" height="6" fill="#dc2626"/>
      <rect x="9" y="6" width="48" height="48" fill="#ef4444"/>
      <!-- Subtle Web Crosslines -->
      <rect x="32" y="6" width="2" height="48" fill="#7f1d1d" opacity="0.5"/>
      <rect x="9" y="20" width="48" height="2" fill="#7f1d1d" opacity="0.5"/>
      <rect x="9" y="38" width="48" height="2" fill="#7f1d1d" opacity="0.5"/>
      <!-- Bold Black-Outlined White Angular Lenses -->
      <rect x="13" y="21" width="16" height="14" fill="#09090b"/>
      <rect x="37" y="21" width="16" height="14" fill="#09090b"/>
      <rect x="16" y="24" width="10" height="8" fill="#ffffff"/>
      <rect x="40" y="24" width="10" height="8" fill="#ffffff"/>
      <rect x="23" y="29" width="3" height="3" fill="#09090b"/>
      <rect x="40" y="29" width="3" height="3" fill="#09090b"/>
      <!-- Blue & Red Suit Shoulders -->
      <rect x="6" y="54" width="54" height="12" fill="#1d4ed8"/>
      <rect x="21" y="54" width="24" height="12" fill="#dc2626"/>
      <rect x="30" y="57" width="6" height="6" fill="#09090b"/>
    </g>
    <text x="33" y="80" text-anchor="middle" class="tag" fill="#f87171">SPIDEY</text>
  </g>

  <!-- 6. HULK (bottom-right) -->
  <g transform="translate(804, 146)">
    <g class="px bob2">
      <!-- Jagged Black Hair -->
      <rect x="9" y="0" width="48" height="12" fill="#09090b"/>
      <rect x="6" y="12" width="12" height="6" fill="#09090b"/>
      <rect x="24" y="12" width="18" height="5" fill="#09090b"/>
      <rect x="48" y="12" width="12" height="6" fill="#09090b"/>
      <!-- Gamma Green Face -->
      <rect x="9" y="12" width="48" height="42" fill="#22c55e"/>
      <rect x="15" y="24" width="36" height="4" fill="#15803d"/>
      <!-- Angry Eyes -->
      <rect x="18" y="28" width="9" height="5" fill="#052e16"/>
      <rect x="39" y="28" width="9" height="5" fill="#052e16"/>
      <rect x="20" y="29" width="5" height="3" fill="#dcfce7"/>
      <rect x="41" y="29" width="5" height="3" fill="#dcfce7"/>
      <!-- Clenched Teeth -->
      <rect x="18" y="41" width="30" height="8" fill="#052e16"/>
      <rect x="20" y="42" width="26" height="6" fill="#f8fafc"/>
      <rect x="26" y="42" width="2" height="6" fill="#cbd5e1"/>
      <rect x="32" y="42" width="2" height="6" fill="#cbd5e1"/>
      <rect x="38" y="42" width="2" height="6" fill="#cbd5e1"/>
      <!-- Broad Shoulders -->
      <rect x="3" y="54" width="60" height="10" fill="#16a34a"/>
    </g>
    <text x="33" y="79" text-anchor="middle" class="tag" fill="#86efac">HULK</text>
  </g>

  <!-- ================= CENTER HUD PANEL (ULTRA CLEAR) ================= -->
  <rect x="224" y="28" width="452" height="206" rx="12" fill="#030a06" fill-opacity="0.88" stroke="#166534" stroke-width="1.5"/>

  <g text-anchor="middle">
    <text x="450" y="60" class="sub" fill="#86efac">STAR CINEPLEX BANGLADESH · TICKET BOT</text>
    <text x="450" y="106" class="title" font-size="34" fill="#f0fdf4" filter="url(#glow)">AVENGERS: DOOMSDAY</text>
    <text x="450" y="132" class="sub" fill="#4ade80">RELEASE DATE · DEC 18, 2026</text>

    <!-- Countdown Box -->
    <rect x="278" y="150" width="344" height="66" rx="8" fill="#052e16" stroke="#22c55e" stroke-width="1.5"/>
    <text x="450" y="170" class="sub" font-size="10" fill="#86efac">COUNTDOWN TO RELEASE (DHAKA TIME)</text>
    ${countdownText}
  </g>

  <!-- Animated Green Radar Sweep Bar -->
  <rect x="0" y="252" width="260" height="3" fill="url(#sweepGrad)" class="scan"/>
</svg>
`;
}
