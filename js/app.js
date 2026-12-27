/* ============================================================================
   AeroPulse GPS — Interface Principal, Mapa Real Satélite/3D & Interações
   ============================================================================ */
(function () {
  const $ = (id) => document.getElementById(id);
  const fmtNum = (n) => (Number(n) || 0).toLocaleString('pt-BR');
  const fmtKm = (n) => (Number(n) || 0).toFixed(2).replace('.', ',');

  let profile = window.AeroStorage.loadProfile();
  let workouts = window.AeroStorage.loadWorkouts();
  let currentMode = profile.defaultMode || 'run';
  let currentMapStyle = profile.mapStyle || 'satellite';
  let is3dTilt = false;
  let activeSummaryWorkout = null;
  let deferredPrompt = null;
  let pocketTapTs = 0;

  // Leaflet Live Map & Summary Map
  let liveMap = null;
  let tileLayer = null;
  let routeGroup = null;
  let runnerMarker = null;
  let startMarker = null;
  let followRunner = true;
  let summaryMap = null;

  const TILE_LAYERS = {
    satellite: {
      label: '🛰️ Satélite',
      url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      attr: 'Esri Imagery'
    },
    dark: {
      label: '🌙 Escuro',
      url: 'https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png',
      attr: 'CARTO Dark'
    },
    light: {
      label: '☀️ Claro',
      url: 'https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png',
      attr: 'CARTO Voyager'
    }
  };

  const MODE_META = {
    walk: { icon: '🚶', name: 'Caminhada' },
    run: { icon: '🏃', name: 'Corrida' },
    bike: { icon: '🚴', name: 'Ciclismo' }
  };

  function showToast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(el._t);
    el._t = setTimeout(() => el.classList.add('hidden'), 3000);
  }

  function applyTheme(theme) {
    profile = window.AeroStorage.saveProfile({ theme });
    document.body.setAttribute('data-theme', theme);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', theme === 'volt' ? '#020503' : '#060911');
    document.querySelectorAll('[data-set-theme]').forEach((b) => {
      b.classList.toggle('active', b.getAttribute('data-set-theme') === theme);
    });
    renderAllStatic();
  }

  function switchTab(tabId) {
    document.querySelectorAll('.pane').forEach((p) => p.classList.toggle('active', p.id === tabId));
    document.querySelectorAll('.tbtn').forEach((b) => b.classList.toggle('active', b.getAttribute('data-tab') === tabId));
    if (tabId === 'paneTrack') {
      ensureLiveMap();
      setTimeout(() => { if (liveMap) liveMap.invalidateSize(); }, 80);
    }
  }

  function syncModeUI() {
    const m = MODE_META[currentMode] || MODE_META.run;
    document.querySelectorAll('#homeModes .mode-chip').forEach((b) => {
      b.classList.toggle('active', b.getAttribute('data-mode') === currentMode);
    });
    $('btnTrackModeCycle').textContent = `${m.icon} ${m.name} ▾`;
  }

  // ---------- MINI ROUTE SVG (PARA CARDS DE HISTÓRICO E ÚLTIMO TREINO) ----------
  function buildMiniRouteSvg(points, w, h) {
    if (!points || points.length < 2) {
      return `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><text x="50%" y="54%" text-anchor="middle" fill="#64748B" font-size="10" font-weight="700">GPS</text></svg>`;
    }
    let minLat = Infinity, maxLat = -Infinity, minLng = Infinity, maxLng = -Infinity;
    points.forEach((p) => {
      if (p[0] < minLat) minLat = p[0];
      if (p[0] > maxLat) maxLat = p[0];
      if (p[1] < minLng) minLng = p[1];
      if (p[1] > maxLng) maxLng = p[1];
    });
    const pad = 10;
    const scale = Math.min((w - pad * 2) / Math.max(0.0003, maxLng - minLng), (h - pad * 2) / Math.max(0.0003, maxLat - minLat));
    const midLat = (minLat + maxLat) / 2;
    const midLng = (minLng + maxLng) / 2;
    const coords = points.map((p) => [
      (w / 2 + (p[1] - midLng) * scale).toFixed(1),
      (h / 2 - (p[0] - midLat) * scale).toFixed(1)
    ]);
    const d = coords.map((c, i) => (i === 0 ? `M${c[0]},${c[1]}` : `L${c[0]},${c[1]}`)).join(' ');
    const accent = profile.theme === 'volt' ? '#C8FF00' : '#FF5722';
    const last = coords[coords.length - 1];
    return `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
      <path d="${d}" fill="none" stroke="${accent}" stroke-width="6" stroke-opacity="0.25" stroke-linecap="round" stroke-linejoin="round"/>
      <path d="${d}" fill="none" stroke="${accent}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>
      <circle cx="${coords[0][0]}" cy="${coords[0][1]}" r="3" fill="#10F58A"/>
      <circle cx="${last[0]}" cy="${last[1]}" r="3.5" fill="#38BDF8" stroke="#FFF" stroke-width="1.2"/>
    </svg>`;
  }

  // ---------- LIVE LEAFLET MAP ----------
  function ensureLiveMap() {
    if (liveMap) return;
    const initCenter = [-8.1205, -34.8965]; // Recife fallback até GPS fixar
    liveMap = L.map('liveMap', {
      zoomControl: false,
      attributionControl: true
    }).setView(initCenter, 16);

    setMapLayer(currentMapStyle);
    routeGroup = L.layerGroup().addTo(liveMap);

    liveMap.on('dragstart', () => { followRunner = false; });

    // Localiza usuário automaticamente ao abrir a aba
    tracker.locateOnce(
      (ll, acc) => {
        if (tracker.status === 'idle') {
          liveMap.setView([ll.lat, ll.lng], 17);
          updateRunnerMarker(ll.lat, ll.lng);
          updateGpsBadge(acc, false);
        }
      },
      () => {
        $('gpsStatusText').textContent = 'Toque Iniciar p/ GPS';
      }
    );
  }

  function setMapLayer(styleKey) {
    currentMapStyle = TILE_LAYERS[styleKey] ? styleKey : 'satellite';
    profile = window.AeroStorage.saveProfile({ mapStyle: currentMapStyle });
    const cfg = TILE_LAYERS[currentMapStyle];
    $('btnMapLayer').textContent = cfg.label;
    if (!liveMap) return;
    if (tileLayer) liveMap.removeLayer(tileLayer);
    tileLayer = L.tileLayer(cfg.url, { maxZoom: 19, attribution: cfg.attr }).addTo(liveMap);
  }

  function updateRunnerMarker(lat, lng) {
    if (!liveMap) return;
    const icon = L.divIcon({ className: '', html: '<div class="runner-beacon"></div>', iconSize: [20, 20], iconAnchor: [10, 10] });
    if (!runnerMarker) {
      runnerMarker = L.marker([lat, lng], { icon, zIndexOffset: 1000 }).addTo(liveMap);
    } else {
      runnerMarker.setLatLng([lat, lng]);
    }
    if (followRunner) {
      liveMap.panTo([lat, lng], { animate: true, duration: 0.45 });
    }
  }

  function clearLiveRoute() {
    if (routeGroup) routeGroup.clearLayers();
    if (startMarker && liveMap) { liveMap.removeLayer(startMarker); startMarker = null; }
  }

  function drawRouteSegment(pt, prev) {
    if (!liveMap || !routeGroup) return;
    if (!prev) {
      startMarker = L.circleMarker([pt.lat, pt.lng], {
        radius: 7, color: '#FFFFFF', weight: 2.5, fillColor: '#10F58A', fillOpacity: 1
      }).addTo(liveMap);
      liveMap.setView([pt.lat, pt.lng], 17);
    } else {
      const col = profile.theme === 'volt' ? '#C8FF00' : (pt.color || '#FF5722');
      // Halo externo neon
      L.polyline([[prev.lat, prev.lng], [pt.lat, pt.lng]], {
        color: col, weight: 12, opacity: 0.25, lineCap: 'round'
      }).addTo(routeGroup);
      // Traço principal nítido
      L.polyline([[prev.lat, prev.lng], [pt.lat, pt.lng]], {
        color: col, weight: 5, opacity: 0.96, lineCap: 'round'
      }).addTo(routeGroup);
    }
    updateRunnerMarker(pt.lat, pt.lng);
  }

  function dropKmMarker(split) {
    if (!liveMap || !routeGroup) return;
    const icon = L.divIcon({
      className: '',
      html: `<div class="km-pin" style="width:26px;height:26px">${split.km}k</div>`,
      iconSize: [26, 26],
      iconAnchor: [13, 13]
    });
    L.marker([split.lat, split.lng], { icon }).addTo(routeGroup);
    showToast(`🏅 Km ${split.km} concluído • ${window.AeroTracker.formatPace(split.paceSec)}/km!`);
  }

  function updateGpsBadge(acc, isDemo) {
    const dot = $('gpsDot');
    const txt = $('gpsStatusText');
    if (isDemo) {
      dot.className = 'gps-dot demo';
      txt.textContent = 'MODO DEMO (4m)';
      return;
    }
    if (acc != null && acc > 0) {
      dot.className = acc <= 15 ? 'gps-dot ok' : 'gps-dot';
      txt.textContent = (acc <= 15 ? 'GPS Forte' : 'GPS Médio') + ` (${acc}m)`;
    }
  }

  // ---------- SPARKLINE RITMO AO VIVO ----------
  function renderLiveWave(series) {
    const svg = $('livePaceWave');
    if (!series || series.length < 2) {
      svg.innerHTML = '<path d="M0,18 L220,18" stroke="rgba(255,255,255,0.14)" stroke-width="1.5" fill="none" stroke-dasharray="4 4"/>';
      return;
    }
    const minP = Math.min(...series);
    const maxP = Math.max(...series, minP + 20);
    const pts = series.map((v, i) => {
      const x = (i / (series.length - 1)) * 220;
      // Ritmo menor = mais rápido = mais alto no gráfico!
      const norm = 1 - ((v - minP) / Math.max(1, maxP - minP));
      const y = 24 - norm * 19;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    });
    const col = profile.theme === 'volt' ? '#C8FF00' : '#38BDF8';
    svg.innerHTML = `<polyline points="${pts.join(' ')}" fill="none" stroke="${col}" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"/>`;
  }

  // ---------- ENGINE CALLBACKS ----------
  const tracker = new window.AeroTracker.TrackerEngine({
    onGpsSignal(acc, lat, lng) {
      updateGpsBadge(acc, tracker.isDemo);
      if (tracker.status === 'idle') updateRunnerMarker(lat, lng);
    },
    onGpsError(msg) {
      $('gpsDot').className = 'gps-dot';
      $('gpsStatusText').textContent = 'Sem GPS';
      showToast('⚠️ ' + msg);
    },
    onPoint(pt, prev) {
      drawRouteSegment(pt, prev);
    },
    onSplit(split) {
      dropKmMarker(split);
    },
    onTick(snap) {
      $('hudKm').textContent = fmtKm(snap.distanceKm);
      $('hudTime').textContent = window.AeroTracker.formatClock(snap.elapsedSec);
      const paceStr = window.AeroTracker.formatPace(snap.currentPaceSec);
      $('hudPace').textContent = paceStr;
      $('hudSteps').textContent = fmtNum(snap.steps);
      $('hudKmh').textContent = snap.kmh.toFixed(1).replace('.', ',');
      $('hudCadence').textContent = String(snap.cadenceSpm || 0);
      $('hudKcal').textContent = fmtNum(snap.kcal);
      $('hudElev').textContent = `⛰️ +${snap.elevationGainM}m`;

      // Velocímetro arco de ritmo (quanto mais rápido, mais cheio o arco!)
      const maxArc = 173;
      let fillFrac = 0;
      if (snap.currentPaceSec > 0 && snap.currentPaceSec < 1200) {
        fillFrac = Math.max(0.08, Math.min(1, (720 - snap.currentPaceSec) / 510));
      }
      $('paceArcFill').style.strokeDashoffset = (maxArc * (1 - fillFrac)).toFixed(1);

      renderLiveWave(snap.paceSeries);

      // Pocket Lock sync
      $('plKm').textContent = `${fmtKm(snap.distanceKm)} km`;
      $('plSub').textContent = `${window.AeroTracker.formatClock(snap.elapsedSec)} • ${fmtNum(snap.steps)} passos • ${paceStr} /km`;

      // Hint pedômetro
      $('stepSourceHint').textContent = snap.isDemo
        ? '🧪 Simulando rota real na Orla (teste)'
        : (snap.sensorActive ? '👟 Sensor de movimento ativo + GPS' : '👟 Pedômetro híbrido calibrado (GPS)');

      // Botões de controle
      const mainBtn = $('btnMainTrack');
      const stopBtn = $('btnStopTrack');
      const demoBtn = $('btnStartDemo');
      if (snap.status === 'idle') {
        mainBtn.textContent = '▶ INICIAR GPS';
        stopBtn.style.display = 'none';
        demoBtn.style.display = 'inline-block';
      } else if (snap.status === 'running') {
        mainBtn.textContent = '⏸ PAUSAR';
        stopBtn.style.display = 'grid';
        demoBtn.style.display = 'none';
      } else {
        mainBtn.textContent = '▶ RETOMAR';
        stopBtn.style.display = 'grid';
        demoBtn.style.display = 'none';
      }
    }
  });

  // ---------- RENDER HOME, HISTÓRICO & PERFIL ----------
  function renderAllStatic() {
    const sum = window.AeroStorage.computeSummary(workouts);
    const isVolt = profile.theme === 'volt';
    const c1 = isVolt ? '#C8FF00' : '#FF5722';
    const c2 = isVolt ? '#10F58A' : '#38BDF8';
    const c3 = isVolt ? '#38BDF8' : '#10F58A';

    $('homeGreeting').textContent = `Olá, ${profile.name} • ${sum.streak > 0 ? `🔥 ${sum.streak} dia(s) seguido(s)` : 'Pronto para a rota'}`;

    // 3D Concentric Rings (Passos, KM, Kcal)
    const pSteps = Math.min(1, sum.todaySteps / Math.max(1, profile.dailyStepGoal));
    const pKm = Math.min(1, sum.todayKm / Math.max(0.1, profile.dailyKmGoal));
    const pKcal = Math.min(1, sum.todayKcal / Math.max(1, profile.dailyKcalGoal));
    const ring = (r, frac, col) => {
      const C = 2 * Math.PI * r;
      const off = C * (1 - Math.max(0.02, frac));
      return `<circle cx="107" cy="107" r="${r}" fill="none" stroke="rgba(255,255,255,0.07)" stroke-width="14"/>
              <circle cx="107" cy="107" r="${r}" fill="none" stroke="${col}" stroke-width="14" stroke-linecap="round"
                stroke-dasharray="${C.toFixed(1)}" stroke-dashoffset="${off.toFixed(1)}" transform="rotate(-90 107 107)" filter="url(#rglow)"/>`;
    };
    $('ringsBox').innerHTML = `
      <svg width="214" height="214" viewBox="0 0 214 214">
        <defs><filter id="rglow" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="3.5" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter></defs>
        ${ring(92, pSteps, c1)}
        ${ring(72, pKm, c2)}
        ${ring(52, pKcal, c3)}
      </svg>
      <div class="rings-center">
        <span class="rc-lbl">Passos Hoje</span>
        <span class="rc-big">${fmtNum(sum.todaySteps)}</span>
        <span class="rc-sub">${Math.round(pSteps * 100)}% da meta</span>
      </div>`;

    $('ringsLegend').innerHTML = `
      <div class="rl-item"><span><i class="rl-dot" style="background:${c1}"></i>Passos</span><strong>${fmtNum(sum.todaySteps)}</strong><span>/${fmtNum(profile.dailyStepGoal)}</span></div>
      <div class="rl-item"><span><i class="rl-dot" style="background:${c2}"></i>Distância</span><strong>${fmtKm(sum.todayKm)}</strong><span>/${profile.dailyKmGoal} km</span></div>
      <div class="rl-item"><span><i class="rl-dot" style="background:${c3}"></i>Calorias</span><strong>${fmtNum(sum.todayKcal)}</strong><span>/${profile.dailyKcalGoal}</span></div>`;

    // Weekly Bars
    const maxWKm = Math.max(profile.dailyKmGoal, ...sum.weekDays.map((d) => d.km), 1);
    const deltaStr = sum.weekDeltaPct != null ? ` (${sum.weekDeltaPct >= 0 ? '↑+' : '↓'}${sum.weekDeltaPct}% vs sem. pass.)` : '';
    $('weekSummaryTxt').textContent = `${fmtKm(sum.thisWeekKm)} km${deltaStr}`;
    $('weekBars').innerHTML = sum.weekDays.map((d) => {
      const hPct = d.km > 0 ? Math.max(10, Math.round((d.km / maxWKm) * 100)) : 5;
      return `<div class="wb-col${d.isToday ? ' today' : ''}">
        <div class="wb-val">${d.km > 0 ? d.km.toFixed(1).replace('.', ',') : ''}</div>
        <div class="wb-track"><div class="wb-fill" style="height:${hPct}%;opacity:${d.km > 0 ? 1 : 0.22}"></div></div>
        <div class="wb-lbl">${d.label}</div>
      </div>`;
    }).join('');

    // Last Workout
    const last = workouts[0] || null;
    if (!last) {
      $('lastWorkoutDate').textContent = 'Nenhum ainda';
      $('lastWorkoutBody').innerHTML = `<div style="font-size:12px;color:var(--dim);line-height:1.45">Toque em <strong>INICIAR TREINO GPS</strong> acima (ou em <strong>🧪 Simular Rota</strong> na aba Treinar) para gravar seu primeiro trajeto com mapa, passos e ritmo!</div>`;
    } else {
      const mm = MODE_META[last.mode] || MODE_META.run;
      $('lastWorkoutDate').textContent = `${last.dateBr} • ${last.timeBr}`;
      $('lastWorkoutBody').innerHTML = `
        <div class="last-card" data-open-workout="${last.id}">
          <div>
            <div style="font-size:11.5px;font-weight:800;color:var(--accent)">${mm.icon} ${mm.name}${last.isDemo ? ' (Demo)' : ''}</div>
            <div style="font-size:26px;font-weight:900;margin:2px 0">${fmtKm(last.distanceKm)} <small style="font-size:13px;color:var(--dim)">km</small></div>
            <div style="font-size:11.5px;color:var(--dim);font-weight:700">⚡ ${window.AeroTracker.formatPace(last.avgPaceSec)}/km • 👟 ${fmtNum(last.steps)} • ⏱️ ${window.AeroTracker.formatClock(last.durationSec)}</div>
          </div>
          <div class="mini-route-box">${buildMiniRouteSvg(last.points, 96, 70)}</div>
        </div>`;
    }

    // History Tab
    $('histTotals').innerHTML = `
      <div class="hud-box"><strong>${fmtKm(sum.totalKm)}</strong><span>Total km</span></div>
      <div class="hud-box"><strong>${fmtNum(sum.totalSteps)}</strong><span>Passos</span></div>
      <div class="hud-box"><strong>${workouts.length}</strong><span>Treinos</span></div>
      <div class="hud-box"><strong>${sum.bestPaceSec ? window.AeroTracker.formatPace(sum.bestPaceSec) : "--'--\""}</strong><span>Melhor /km</span></div>`;

    $('histList').innerHTML = workouts.length ? workouts.map((w) => {
      const mm = MODE_META[w.mode] || MODE_META.run;
      return `<div class="hist-item" data-open-workout="${w.id}">
        <div class="hist-meta">
          <div class="hist-top"><span>${mm.icon} ${mm.name}${w.isDemo ? ' • Demo' : ''}</span><span>•</span><span>${w.dateBr} ${w.timeBr}</span></div>
          <div class="hist-km">${fmtKm(w.distanceKm)} <small>km</small></div>
          <div class="hist-sub">
            <span>⚡ ${window.AeroTracker.formatPace(w.avgPaceSec)}/km</span>
            <span>👟 ${fmtNum(w.steps)} passos</span>
            <span>⏱️ ${window.AeroTracker.formatClock(w.durationSec)}</span>
            <span>🔥 ${w.kcal || 0} kcal</span>
          </div>
        </div>
        <div class="mini-route-box">${buildMiniRouteSvg(w.points, 96, 70)}</div>
      </div>`;
    }).join('') : `<div class="card" style="text-align:center;color:var(--dim);padding:32px 16px">Seus treinos gravados por GPS aparecerão aqui com mapa, parciais por km e botão para compartilhar no WhatsApp/Instagram.</div>`;

    // Profile: Streak & Achievements
    $('streakBadge').textContent = `${sum.streak} dia${sum.streak === 1 ? '' : 's'} seguido${sum.streak === 1 ? '' : 's'}`;
    $('streakRow').innerHTML = sum.weekDays.map((d) =>
      `<div class="st-day${d.active ? ' done' : ''}"><span>${d.label}</span><i>🔥</i></div>`
    ).join('');

    const unlockedCount = sum.achievements.filter((a) => a.unlocked).length;
    $('achCount').textContent = `${unlockedCount}/${sum.achievements.length}`;
    $('achGrid').innerHTML = sum.achievements.map((a) =>
      `<div class="ach-card${a.unlocked ? ' unlocked' : ''}">
        <div class="ach-ico">${a.icon}</div>
        <div class="ach-t">${a.title}</div>
        <div class="ach-d">${a.desc}</div>
        <div class="ach-bar"><i style="width:${a.prog}%"></i></div>
      </div>`
    ).join('');

    // Profile Inputs
    $('inpName').value = profile.name || '';
    $('inpHeight').value = profile.heightCm || 175;
    $('inpWeight').value = profile.weightKg || 78;
    $('inpStepGoal').value = profile.dailyStepGoal || 10000;
    $('inpKmGoal').value = profile.dailyKmGoal || 5;

    // Voice toggle UI
    $('btnVoiceToggle').classList.toggle('on', !!profile.voiceCoach);
    $('btnVoiceToggle').textContent = profile.voiceCoach ? '🔊 Voz ON' : '🔇 Voz OFF';
  }

  // ---------- SUMMARY MODAL ----------
  function openSummaryModal(workout) {
    if (!workout) return;
    activeSummaryWorkout = workout;
    const mm = MODE_META[workout.mode] || MODE_META.run;
    $('sumTitle').textContent = `${mm.icon} ${mm.name} — ${fmtKm(workout.distanceKm)} km`;
    $('sumSub').textContent = `${workout.dateBr} às ${workout.timeBr}${workout.isDemo ? ' • Simulação' : ' • GPS Real'}`;

    $('sumStats').innerHTML = `
      <div class="hud-box"><strong style="color:var(--accent)">${window.AeroTracker.formatPace(workout.avgPaceSec)}</strong><span>Ritmo /km</span></div>
      <div class="hud-box"><strong style="color:var(--accent2)">${fmtNum(workout.steps)}</strong><span>Passos</span></div>
      <div class="hud-box"><strong>${window.AeroTracker.formatClock(workout.durationSec)}</strong><span>Tempo</span></div>
      <div class="hud-box"><strong style="color:var(--accent3)">${workout.kcal || 0}</strong><span>Kcal</span></div>`;

    $('sumElevLbl').textContent = `⛰️ +${workout.elevationGainM || 0}m • Vel. ${String(workout.avgKmh || 0).replace('.', ',')} km/h`;

    // Pace Curve SVG
    const ps = workout.paceSeries || [];
    if (ps.length >= 2) {
      const minP = Math.min(...ps);
      const maxP = Math.max(...ps, minP + 25);
      const coords = ps.map((v, i) => {
        const x = (i / (ps.length - 1)) * 320;
        const norm = 1 - ((v - minP) / Math.max(1, maxP - minP));
        const y = 58 - norm * 46;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      });
      const col = profile.theme === 'volt' ? '#C8FF00' : '#38BDF8';
      $('sumPaceChart').innerHTML = `
        <defs><linearGradient id="spFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${col}" stop-opacity="0.35"/><stop offset="100%" stop-color="${col}" stop-opacity="0"/></linearGradient></defs>
        <polygon points="0,66 ${coords.join(' ')} 320,66" fill="url(#spFill)"/>
        <polyline points="${coords.join(' ')}" fill="none" stroke="${col}" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>`;
    } else {
      $('sumPaceChart').innerHTML = '<text x="50%" y="54%" text-anchor="middle" fill="#64748B" font-size="11" font-weight="700">Treino curto — ande mais para curva detalhada</text>';
    }

    // Splits por KM
    const splits = workout.splits || [];
    if (splits.length) {
      $('sumSplitsCard').style.display = 'block';
      const fast = Math.min(...splits.map((s) => s.paceSec));
      const slow = Math.max(...splits.map((s) => s.paceSec), fast + 15);
      $('sumSplitsSub').textContent = `Melhor Km: ${window.AeroTracker.formatPace(fast)}`;
      $('sumSplitsList').innerHTML = splits.map((s) => {
        const pct = Math.max(25, Math.round((1 - (s.paceSec - fast) / Math.max(1, slow - fast)) * 100));
        return `<div class="split-row">
          <span>Km ${s.km}</span>
          <div class="split-bar-bg"><i style="width:${pct}%"></i></div>
          <span style="text-align:right;color:var(--accent)">${window.AeroTracker.formatPace(s.paceSec)}</span>
        </div>`;
      }).join('');
    } else {
      $('sumSplitsCard').style.display = 'none';
    }

    $('summaryModal').classList.remove('hidden');

    // Interactive Leaflet Summary Map
    setTimeout(() => {
      if (summaryMap) { summaryMap.remove(); summaryMap = null; }
      summaryMap = L.map('summaryMap', { zoomControl: false, attributionControl: false });
      const cfg = TILE_LAYERS[currentMapStyle] || TILE_LAYERS.satellite;
      L.tileLayer(cfg.url, { maxZoom: 19 }).addTo(summaryMap);

      const pts = workout.points || [];
      if (pts.length >= 2) {
        const bounds = [];
        for (let i = 1; i < pts.length; i++) {
          const col = profile.theme === 'volt' ? '#C8FF00' : (pts[i][2] || '#FF5722');
          L.polyline([[pts[i - 1][0], pts[i - 1][1]], [pts[i][0], pts[i][1]]], { color: col, weight: 5, opacity: 0.95 }).addTo(summaryMap);
          bounds.push([pts[i][0], pts[i][1]]);
        }
        bounds.push([pts[0][0], pts[0][1]]);
        L.circleMarker([pts[0][0], pts[0][1]], { radius: 6, color: '#FFF', weight: 2, fillColor: '#10F58A', fillOpacity: 1 }).addTo(summaryMap);
        const end = pts[pts.length - 1];
        L.circleMarker([end[0], end[1]], { radius: 6, color: '#FFF', weight: 2, fillColor: '#FF5722', fillOpacity: 1 }).addTo(summaryMap);
        summaryMap.fitBounds(bounds, { padding: [24, 24] });
      } else {
        summaryMap.setView([-8.1205, -34.8965], 15);
      }
    }, 60);
  }

  function closeSummaryModal() {
    $('summaryModal').classList.add('hidden');
    activeSummaryWorkout = null;
  }

  // ---------- EVENT LISTENERS ----------
  document.addEventListener('click', (e) => {
    const t = e.target;

    const tabBtn = t.closest('[data-tab]');
    if (tabBtn) { switchTab(tabBtn.getAttribute('data-tab')); return; }

    const modeBtn = t.closest('#homeModes [data-mode]');
    if (modeBtn) {
      currentMode = modeBtn.getAttribute('data-mode');
      profile = window.AeroStorage.saveProfile({ defaultMode: currentMode });
      syncModeUI();
      return;
    }

    const themeBtn = t.closest('[data-set-theme]');
    if (themeBtn) {
      applyTheme(themeBtn.getAttribute('data-set-theme'));
      showToast('🎨 Tema visual atualizado!');
      return;
    }

    const openW = t.closest('[data-open-workout]');
    if (openW) {
      const id = openW.getAttribute('data-open-workout');
      const found = workouts.find((w) => w.id === id);
      if (found) openSummaryModal(found);
      return;
    }
  });

  $('btnQuickTheme').addEventListener('click', () => {
    applyTheme(profile.theme === 'volt' ? 'coral' : 'volt');
    showToast(profile.theme === 'volt' ? '⚡ Tema PulseTrack Volt ativado' : '🔥 Tema AeroStride Coral ativado');
  });

  $('btnHomeStart').addEventListener('click', () => {
    switchTab('paneTrack');
    if (tracker.status === 'idle') {
      clearLiveRoute();
      followRunner = true;
      tracker.start(currentMode, false);
    }
  });

  $('btnTrackModeCycle').addEventListener('click', () => {
    if (tracker.status !== 'idle') { showToast('Finalize o treino antes de trocar a modalidade.'); return; }
    const order = ['walk', 'run', 'bike'];
    currentMode = order[(order.indexOf(currentMode) + 1) % order.length];
    profile = window.AeroStorage.saveProfile({ defaultMode: currentMode });
    syncModeUI();
  });

  $('btnMapLayer').addEventListener('click', () => {
    const order = ['satellite', 'dark', 'light'];
    const next = order[(order.indexOf(currentMapStyle) + 1) % order.length];
    setMapLayer(next);
  });

  $('btnMap3d').addEventListener('click', () => {
    is3dTilt = !is3dTilt;
    $('mapWrapper').classList.toggle('tilt-3d', is3dTilt);
    $('btnMap3d').classList.toggle('active', is3dTilt);
    setTimeout(() => { if (liveMap) liveMap.invalidateSize(); }, 360);
  });

  $('btnCenterMap').addEventListener('click', () => {
    followRunner = true;
    if (runnerMarker && liveMap) {
      liveMap.setView(runnerMarker.getLatLng(), 17, { animate: true });
    } else {
      tracker.locateOnce((ll, acc) => {
        if (liveMap) liveMap.setView([ll.lat, ll.lng], 17);
        updateRunnerMarker(ll.lat, ll.lng);
        updateGpsBadge(acc, false);
      });
    }
  });

  $('btnVoiceToggle').addEventListener('click', () => {
    profile = window.AeroStorage.saveProfile({ voiceCoach: !profile.voiceCoach });
    $('btnVoiceToggle').classList.toggle('on', profile.voiceCoach);
    $('btnVoiceToggle').textContent = profile.voiceCoach ? '🔊 Voz ON' : '🔇 Voz OFF';
    showToast(profile.voiceCoach ? '🔊 Treinador por voz ativado' : '🔇 Treinador por voz silenciado');
  });

  $('btnMainTrack').addEventListener('click', () => {
    if (tracker.status === 'idle') {
      clearLiveRoute();
      followRunner = true;
      tracker.start(currentMode, false);
    } else if (tracker.status === 'running') {
      tracker.pause();
    } else {
      tracker.resume();
    }
  });

  $('btnStartDemo').addEventListener('click', () => {
    clearLiveRoute();
    followRunner = true;
    tracker.start(currentMode, true);
    showToast('🧪 Simulação iniciada — veja o trajeto, ritmo e passos ao vivo!');
  });

  $('btnStopTrack').addEventListener('click', () => {
    const w = tracker.finish();
    if (!w) return;
    if (w.distanceKm < 0.01 && w.durationSec < 5) {
      showToast('Treino muito curto descartado.');
      clearLiveRoute();
      return;
    }
    workouts = window.AeroStorage.saveWorkout(w);
    renderAllStatic();
    clearLiveRoute();
    openSummaryModal(w);
    showToast('✅ Treino salvo no histórico!');
  });

  // Pocket Lock (tela quase preta + WakeLock + double-tap unlock)
  $('btnPocketLock').addEventListener('click', () => {
    $('pocketLock').classList.remove('hidden');
  });
  $('btnPocketUnlock').addEventListener('click', () => {
    const now = Date.now();
    if (now - pocketTapTs < 650) {
      $('pocketLock').classList.add('hidden');
      pocketTapTs = 0;
    } else {
      pocketTapTs = now;
      $('btnPocketUnlock').textContent = '🔓 Toque mais 1x rápido!';
      setTimeout(() => { $('btnPocketUnlock').textContent = '🔓 Toque 2x para desbloquear'; }, 900);
    }
  });

  // Summary Modal Actions
  $('btnCloseSummary').addEventListener('click', closeSummaryModal);
  $('summaryModal').addEventListener('click', (e) => {
    if (e.target.id === 'summaryModal') closeSummaryModal();
  });
  $('btnShareCard').addEventListener('click', () => {
    if (!activeSummaryWorkout) return;
    window.AeroShareCard.shareOrDownload(activeSummaryWorkout, profile, (msg) => showToast(msg));
  });
  $('btnDeleteWorkout').addEventListener('click', () => {
    if (!activeSummaryWorkout) return;
    workouts = window.AeroStorage.deleteWorkout(activeSummaryWorkout.id);
    closeSummaryModal();
    renderAllStatic();
    showToast('🗑️ Treino removido.');
  });

  // Profile Save
  $('btnSaveProfile').addEventListener('click', () => {
    profile = window.AeroStorage.saveProfile({
      name: $('inpName').value.trim() || 'Atleta',
      heightCm: Math.max(120, Math.min(230, Number($('inpHeight').value) || 175)),
      weightKg: Math.max(35, Math.min(200, Number($('inpWeight').value) || 78)),
      dailyStepGoal: Math.max(1000, Number($('inpStepGoal').value) || 10000),
      dailyKmGoal: Math.max(1, Number($('inpKmGoal').value) || 5)
    });
    renderAllStatic();
    showToast('✅ Calibragem salva! Passos e calorias atualizados.');
  });

  // PWA Install Prompt & Service Worker
  const isStandalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  if (isStandalone) {
    $('btnHomeInstall').style.display = 'none';
  }

  function handleInstallClick() {
    if (deferredPrompt) {
      deferredPrompt.prompt();
      deferredPrompt.userChoice.then((choice) => {
        if (choice && choice.outcome === 'accepted') {
          showToast('✅ AeroPulse instalado na tela inicial!');
          $('btnHomeInstall').style.display = 'none';
          $('btnInstallPwa').style.display = 'none';
        }
        deferredPrompt = null;
      });
    } else {
      $('installNativeBox').style.display = 'none';
      $('installModal').classList.remove('hidden');
    }
  }

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPrompt = e;
    $('btnInstallPwa').style.display = 'inline-flex';
    $('btnHomeInstall').style.display = 'inline-flex';
    $('installNativeBox').style.display = 'block';
  });
  $('btnHomeInstall').addEventListener('click', handleInstallClick);
  $('btnInstallPwa').addEventListener('click', handleInstallClick);
  $('btnTriggerInstall').addEventListener('click', () => {
    $('installModal').classList.add('hidden');
    handleInstallClick();
  });
  $('btnCloseInstall').addEventListener('click', () => $('installModal').classList.add('hidden'));
  $('installModal').addEventListener('click', (e) => {
    if (e.target.id === 'installModal') $('installModal').classList.add('hidden');
  });

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    });
  }

  // Init
  applyTheme(profile.theme || 'coral');
  syncModeUI();
  renderAllStatic();
})();
