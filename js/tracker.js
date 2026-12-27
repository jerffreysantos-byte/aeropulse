/* ============================================================================
   AeroPulse GPS — Motor de GPS Real, Pedômetro Híbrido, Ritmo, Parciais & Voz
   ============================================================================ */
window.AeroTracker = (function () {
  const EARTH_R = 6371000; // metros

  function haversineMeters(lat1, lon1, lat2, lon2) {
    const toRad = (d) => (d * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) *
      Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return EARTH_R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function formatPace(secPerKm) {
    if (!secPerKm || !isFinite(secPerKm) || secPerKm <= 0 || secPerKm > 3599) return "--'--\"";
    const m = Math.floor(secPerKm / 60);
    const s = Math.round(secPerKm % 60);
    if (s === 60) return `${m + 1}'00"`;
    return `${m}'${String(s).padStart(2, '0')}"`;
  }

  function formatClock(totalSec) {
    const s = Math.max(0, Math.floor(totalSec || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
    return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  }

  function getStrideMeters(heightCm, mode) {
    const h = Number(heightCm) || 175;
    if (mode === 'run') return (h * 0.56) / 100;
    if (mode === 'bike') return 0;
    return (h * 0.415) / 100;
  }

  function calcKcal(distanceKm, durationSec, weightKg, mode) {
    const w = Number(weightKg) || 78;
    if (mode === 'bike') {
      const hours = (durationSec || 0) / 3600;
      return Math.round(w * 7.5 * hours);
    }
    const factor = mode === 'run' ? 1.036 : 0.72;
    return Math.round(distanceKm * w * factor);
  }

  // Cor do trajeto por velocidade/ritmo (mapa de calor de ritmo)
  function paceColor(secPerKm, mode) {
    if (!secPerKm || !isFinite(secPerKm)) return '#38BDF8';
    if (mode === 'bike') {
      const kmh = 3600 / secPerKm;
      if (kmh >= 26) return '#FF5722';
      if (kmh >= 18) return '#10F58A';
      return '#38BDF8';
    }
    if (mode === 'walk') {
      if (secPerKm <= 540) return '#FF5722'; // <= 9'00"/km caminhada forte
      if (secPerKm <= 690) return '#10F58A'; // <= 11'30"/km ritmo firme
      return '#38BDF8';
    }
    // run
    if (secPerKm <= 300) return '#FF5722'; // <= 5'00"/km forte
    if (secPerKm <= 375) return '#F59E0B'; // <= 6'15"/km moderado
    if (secPerKm <= 480) return '#10F58A'; // <= 8'00"/km leve
    return '#38BDF8';
  }

  function speakPT(text, enabled) {
    if (!enabled) return;
    try {
      if (!('speechSynthesis' in window)) return;
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'pt-BR';
      u.rate = 1.04;
      u.pitch = 1.0;
      window.speechSynthesis.speak(u);
    } catch {}
  }

  class TrackerEngine {
    constructor(callbacks) {
      this.cb = callbacks || {};
      this.mode = 'run';
      this.status = 'idle'; // 'idle' | 'running' | 'paused'
      this.isDemo = false;

      this.points = []; // { lat, lng, alt, ts, acc, speedMs, paceSec, distM, color }
      this.splits = []; // { km, splitSec, cumSec, paceSec, lat, lng }
      this.paceSeries = []; // últimos valores de ritmo p/ gráfico ao vivo

      this.distanceM = 0;
      this.elapsedSec = 0;
      this.elevationGainM = 0;
      this.lastAlt = null;
      this.currentSpeedMs = 0;
      this.currentPaceSec = 0;
      this.currentAcc = null;
      this.currentHeading = 0;

      // Pedômetro híbrido (Acelerômetro real + fallback calibrado GPS)
      this.sensorSteps = 0;
      this.sensorActive = false;
      this.lastPeakTs = 0;
      this.lastAccelMag = 9.8;
      this.steps = 0;
      this.cadenceSpm = 0;

      this.watchId = null;
      this.timerId = null;
      this.demoTimerId = null;
      this.wakeLock = null;
      this.startEpoch = 0;
      this.lastTickEpoch = 0;
      this.lastSplitKm = 0;
      this.lastSplitSec = 0;
      this.motionHandler = null;
      this.lastLatLng = null;

      this._bindVisibilityWakeLock();
    }

    _bindVisibilityWakeLock() {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible' && this.status === 'running') {
          this.acquireWakeLock();
        }
      });
    }

    async acquireWakeLock() {
      try {
        if ('wakeLock' in navigator && !this.wakeLock) {
          this.wakeLock = await navigator.wakeLock.request('screen');
          this.wakeLock.addEventListener('release', () => { this.wakeLock = null; });
        }
      } catch {}
    }

    releaseWakeLock() {
      try {
        if (this.wakeLock) { this.wakeLock.release(); this.wakeLock = null; }
      } catch {}
    }

    // Solicita permissão do acelerômetro (iOS 13+ exige gesto do usuário)
    async attachPedometer() {
      if (this.mode === 'bike') return;
      try {
        if (typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function') {
          const perm = await DeviceMotionEvent.requestPermission();
          if (perm !== 'granted') return;
        }
        if (this.motionHandler) window.removeEventListener('devicemotion', this.motionHandler);
        this.motionHandler = (ev) => {
          if (this.status !== 'running' || this.isDemo) return;
          const a = ev.accelerationIncludingGravity || ev.acceleration;
          if (!a || a.x == null) return;
          const mag = Math.sqrt(a.x * a.x + a.y * a.y + a.z * a.z);
          const now = Date.now();
          const threshold = this.mode === 'run' ? 12.6 : 11.4;
          const minGap = this.mode === 'run' ? 250 : 360;
          if (mag > threshold && this.lastAccelMag <= threshold && (now - this.lastPeakTs) > minGap) {
            this.sensorSteps++;
            this.sensorActive = true;
            this.lastPeakTs = now;
            this._recomputeSteps();
          }
          this.lastAccelMag = mag;
        };
        window.addEventListener('devicemotion', this.motionHandler, { passive: true });
      } catch {}
    }

    detachPedometer() {
      if (this.motionHandler) {
        window.removeEventListener('devicemotion', this.motionHandler);
        this.motionHandler = null;
      }
    }

    _recomputeSteps() {
      if (this.mode === 'bike') {
        this.steps = 0;
        this.cadenceSpm = 0;
        return;
      }
      const profile = window.AeroStorage.loadProfile();
      const stride = getStrideMeters(profile.heightCm, this.mode);
      const gpsSteps = stride > 0 ? Math.round(this.distanceM / stride) : 0;

      if (this.isDemo) {
        this.steps = gpsSteps;
      } else if (this.sensorActive && this.sensorSteps > 0) {
        // Se o sensor estiver ativo, usa o maior entre sensor e 85% do GPS para evitar perda no bolso
        this.steps = Math.max(this.sensorSteps, Math.round(gpsSteps * 0.9));
      } else {
        this.steps = gpsSteps;
      }
      const mins = Math.max(0.1, this.elapsedSec / 60);
      this.cadenceSpm = this.elapsedSec >= 5 ? Math.min(220, Math.round(this.steps / mins)) : 0;
    }

    // Localiza posição inicial no mapa antes mesmo de iniciar o treino
    locateOnce(onFound, onErr) {
      if (!('geolocation' in navigator)) {
        if (onErr) onErr('GPS não disponível neste navegador.');
        return;
      }
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          this.currentAcc = Math.round(pos.coords.accuracy || 0);
          this.lastLatLng = { lat: pos.coords.latitude, lng: pos.coords.longitude };
          if (onFound) onFound(this.lastLatLng, this.currentAcc);
        },
        (err) => { if (onErr) onErr(err.message); },
        { enableHighAccuracy: true, timeout: 12000, maximumAge: 5000 }
      );
    }

    async start(mode, demoMode) {
      this.reset();
      this.mode = mode || 'run';
      this.isDemo = !!demoMode;
      this.status = 'running';
      this.startEpoch = Date.now();
      this.lastTickEpoch = Date.now();

      const profile = window.AeroStorage.loadProfile();
      this.acquireWakeLock();
      if (!this.isDemo) await this.attachPedometer();

      const modeName = this.mode === 'walk' ? 'caminhada' : (this.mode === 'bike' ? 'ciclismo' : 'corrida');
      speakPT(`Iniciando ${modeName} com GPS.`, profile.voiceCoach);

      this.timerId = setInterval(() => {
        if (this.status !== 'running') return;
        const now = Date.now();
        this.elapsedSec += (now - this.lastTickEpoch) / 1000;
        this.lastTickEpoch = now;
        this._recomputeSteps();
        this._emitTick();
      }, 500);

      if (this.isDemo) {
        this._startDemoLoop();
      } else {
        this._startRealGps();
      }
      this._emitTick();
    }

    _startRealGps() {
      if (!('geolocation' in navigator)) {
        if (this.cb.onGpsError) this.cb.onGpsError('Seu dispositivo não suporta GPS pelo navegador.');
        return;
      }
      this.watchId = navigator.geolocation.watchPosition(
        (pos) => this._handleGpsFix(pos.coords, pos.timestamp || Date.now()),
        (err) => {
          const msg = err.code === 1
            ? 'Permissão de localização negada. Ative o GPS nas configurações do navegador.'
            : (err.code === 2 ? 'Sinal GPS indisponível. Tente em área aberta.' : 'Buscando sinal GPS...');
          if (this.cb.onGpsError) this.cb.onGpsError(msg);
        },
        { enableHighAccuracy: true, timeout: 15000, maximumAge: 1000 }
      );
    }

    _handleGpsFix(coords, ts) {
      const acc = Math.round(coords.accuracy || 0);
      this.currentAcc = acc;
      if (coords.heading != null && !isNaN(coords.heading)) {
        this.currentHeading = Math.round(coords.heading);
      }

      // Sempre envia atualização de sinal para o badge GPS
      if (this.cb.onGpsSignal) this.cb.onGpsSignal(acc, coords.latitude, coords.longitude);
      if (this.status !== 'running') return;

      // Descarta leituras com baixa precisão (> 40m) exceto primeiro ponto
      if (this.points.length > 0 && acc > 40) return;

      const lat = coords.latitude;
      const lng = coords.longitude;
      const alt = coords.altitude != null && !isNaN(coords.altitude) ? coords.altitude : null;
      const prev = this.points.length ? this.points[this.points.length - 1] : null;

      if (prev) {
        const dM = haversineMeters(prev.lat, prev.lng, lat, lng);
        const dtS = Math.max(0.5, (ts - prev.ts) / 1000);
        const segSpeed = dM / dtS;

        // Filtro anti-ruído parado (< 2.5m) e anti-salto GPS (> 14 m/s caminhada/corrida, > 28 m/s bike)
        const maxSpeed = this.mode === 'bike' ? 28 : 14;
        if (dM < 2.5) return;
        if (segSpeed > maxSpeed) return;

        this.distanceM += dM;

        // Ganho de elevação filtrado (ignora oscilação < 1.5m)
        if (alt !== null && this.lastAlt !== null) {
          const dAlt = alt - this.lastAlt;
          if (dAlt > 1.5 && dAlt < 35) {
            this.elevationGainM += dAlt;
            this.lastAlt = alt;
          } else if (dAlt < -1.5) {
            this.lastAlt = alt;
          }
        } else if (alt !== null) {
          this.lastAlt = alt;
        }

        // Velocidade suavizada (usa média dos últimos 20-80m)
        const nativeSpd = (coords.speed != null && coords.speed > 0.3 && coords.speed < maxSpeed) ? coords.speed : segSpeed;
        this.currentSpeedMs = this.currentSpeedMs > 0 ? (this.currentSpeedMs * 0.55 + nativeSpd * 0.45) : nativeSpd;
        this.currentPaceSec = this.currentSpeedMs > 0.3 ? (1000 / this.currentSpeedMs) : 0;
      } else {
        if (alt !== null) this.lastAlt = alt;
      }

      const color = paceColor(this.currentPaceSec, this.mode);
      const pt = {
        lat, lng, alt, ts, acc,
        speedMs: this.currentSpeedMs,
        paceSec: this.currentPaceSec,
        distM: this.distanceM,
        color
      };
      this.points.push(pt);
      if (this.currentPaceSec > 0 && this.currentPaceSec < 1800) {
        this.paceSeries.push(Math.round(this.currentPaceSec));
        if (this.paceSeries.length > 60) this.paceSeries.shift();
      }

      this._checkKmSplit(lat, lng);
      this._recomputeSteps();
      if (this.cb.onPoint) this.cb.onPoint(pt, prev);
      this._emitTick();
    }

    _checkKmSplit(lat, lng) {
      const fullKm = Math.floor(this.distanceM / 1000);
      if (fullKm > this.lastSplitKm) {
        const splitSec = Math.max(1, Math.round(this.elapsedSec - this.lastSplitSec));
        const split = {
          km: fullKm,
          splitSec,
          cumSec: Math.round(this.elapsedSec),
          paceSec: splitSec,
          lat,
          lng
        };
        this.splits.push(split);
        this.lastSplitKm = fullKm;
        this.lastSplitSec = this.elapsedSec;

        const profile = window.AeroStorage.loadProfile();
        const pm = Math.floor(splitSec / 60);
        const ps = splitSec % 60;
        speakPT(`Quilômetro ${fullKm} concluído. Ritmo de ${pm} minutos e ${ps} segundos.`, profile.voiceCoach);
        if (this.cb.onSplit) this.cb.onSplit(split);
      }
    }

    // Simulador realista na Orla de Boa Viagem (Recife) para teste imediato dentro de casa
    _startDemoLoop() {
      const baseLat = this.lastLatLng ? this.lastLatLng.lat : -8.1205;
      const baseLng = this.lastLatLng ? this.lastLatLng.lng : -34.8965;
      // Circuito realista (~3.2km) com variação natural de ritmo
      const offsets = [
        [0, 0], [0.0008, 0.0004], [0.0018, 0.0009], [0.0029, 0.0014], [0.0041, 0.0019],
        [0.0052, 0.0024], [0.0064, 0.0029], [0.0074, 0.0033], [0.0083, 0.0030], [0.0089, 0.0022],
        [0.0087, 0.0011], [0.0079, 0.0003], [0.0068, -0.0004], [0.0056, -0.0009], [0.0043, -0.0013],
        [0.0031, -0.0015], [0.0019, -0.0012], [0.0009, -0.0007], [0.0002, -0.0002]
      ];
      let idx = 0;
      let sub = 0;
      let altSim = 12;

      const emitDemoStep = () => {
        if (this.status !== 'running') return;
        const a = offsets[idx % offsets.length];
        const b = offsets[(idx + 1) % offsets.length];
        const t = sub / 4;
        const lat = baseLat + a[0] + (b[0] - a[0]) * t;
        const lng = baseLng + a[1] + (b[1] - a[1]) * t;
        const speedBase = this.mode === 'bike' ? 6.4 : (this.mode === 'walk' ? 1.65 : 3.25);
        const wave = Math.sin((idx * 4 + sub) * 0.45) * 0.65;
        const spd = Math.max(1.1, speedBase + wave);
        altSim += Math.sin((idx * 4 + sub) * 0.35) * 1.4;

        // No modo demo, avança o relógio proporcional à distância simulada para ritmo realista
        const prev = this.points.length ? this.points[this.points.length - 1] : null;
        if (prev) {
          const d = haversineMeters(prev.lat, prev.lng, lat, lng);
          this.elapsedSec += d / spd;
          this.lastTickEpoch = Date.now();
        }
        this._handleGpsFix(
          { latitude: lat, longitude: lng, altitude: altSim, accuracy: 4, speed: spd, heading: (idx * 22) % 360 },
          Date.now()
        );
        sub++;
        if (sub >= 4) { sub = 0; idx++; }
      };

      emitDemoStep();
      this.demoTimerId = setInterval(emitDemoStep, 900);
    }

    pause() {
      if (this.status !== 'running') return;
      this.status = 'paused';
      const profile = window.AeroStorage.loadProfile();
      speakPT('Treino pausado.', profile.voiceCoach);
      this._emitTick();
    }

    resume() {
      if (this.status !== 'paused') return;
      this.status = 'running';
      this.lastTickEpoch = Date.now();
      this.acquireWakeLock();
      const profile = window.AeroStorage.loadProfile();
      speakPT('Treino retomado.', profile.voiceCoach);
      this._emitTick();
    }

    finish() {
      if (this.status === 'idle') return null;
      const profile = window.AeroStorage.loadProfile();
      const distKm = Math.round((this.distanceM / 1000) * 100) / 100;
      const durSec = Math.max(1, Math.round(this.elapsedSec));
      const avgPaceSec = distKm > 0.02 ? Math.round(durSec / distKm) : 0;
      const avgKmh = durSec > 0 ? Math.round(((distKm / (durSec / 3600)) * 10)) / 10 : 0;
      const kcal = calcKcal(distKm, durSec, profile.weightKg, this.mode);

      // Comprime pontos para salvar leve no localStorage (máx ~280 pontos)
      let savedPts = this.points.map((p) => [
        Math.round(p.lat * 1e5) / 1e5,
        Math.round(p.lng * 1e5) / 1e5,
        p.color,
        p.alt != null ? Math.round(p.alt) : null
      ]);
      if (savedPts.length > 280) {
        const step = savedPts.length / 280;
        const sampled = [];
        for (let i = 0; i < 280; i++) sampled.push(savedPts[Math.floor(i * step)]);
        sampled.push(savedPts[savedPts.length - 1]);
        savedPts = sampled;
      }

      const now = new Date();
      const workout = {
        id: 'w_' + Date.now(),
        mode: this.mode,
        isDemo: this.isDemo,
        dateIso: window.AeroStorage.isoDateLocal(now),
        dateBr: now.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' }),
        timeBr: now.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }),
        distanceKm: distKm,
        durationSec: durSec,
        avgPaceSec,
        avgKmh,
        steps: this.steps,
        cadenceSpm: this.cadenceSpm,
        kcal,
        elevationGainM: Math.round(this.elevationGainM),
        splits: this.splits.slice(),
        paceSeries: this.paceSeries.slice(),
        points: savedPts
      };

      speakPT(`Treino finalizado. ${distKm.toFixed(2).replace('.', ',')} quilômetros percorridos.`, profile.voiceCoach);
      this.stopAll();
      return workout;
    }

    stopAll() {
      this.status = 'idle';
      if (this.watchId != null && 'geolocation' in navigator) {
        navigator.geolocation.clearWatch(this.watchId);
        this.watchId = null;
      }
      if (this.timerId) { clearInterval(this.timerId); this.timerId = null; }
      if (this.demoTimerId) { clearInterval(this.demoTimerId); this.demoTimerId = null; }
      this.detachPedometer();
      this.releaseWakeLock();
      this._emitTick();
    }

    reset() {
      this.stopAll();
      this.points = [];
      this.splits = [];
      this.paceSeries = [];
      this.distanceM = 0;
      this.elapsedSec = 0;
      this.elevationGainM = 0;
      this.lastAlt = null;
      this.currentSpeedMs = 0;
      this.currentPaceSec = 0;
      this.sensorSteps = 0;
      this.sensorActive = false;
      this.steps = 0;
      this.cadenceSpm = 0;
      this.lastSplitKm = 0;
      this.lastSplitSec = 0;
    }

    getSnapshot() {
      const profile = window.AeroStorage.loadProfile();
      const distKm = this.distanceM / 1000;
      const avgPaceSec = distKm > 0.02 ? (this.elapsedSec / distKm) : 0;
      const kmh = this.currentSpeedMs * 3.6;
      const kcal = calcKcal(distKm, this.elapsedSec, profile.weightKg, this.mode);
      return {
        status: this.status,
        mode: this.mode,
        isDemo: this.isDemo,
        distanceKm: distKm,
        elapsedSec: this.elapsedSec,
        currentPaceSec: this.currentPaceSec || avgPaceSec,
        avgPaceSec,
        kmh,
        steps: this.steps,
        sensorActive: this.sensorActive,
        cadenceSpm: this.cadenceSpm,
        kcal,
        elevationGainM: Math.round(this.elevationGainM),
        acc: this.currentAcc,
        heading: this.currentHeading,
        splits: this.splits,
        paceSeries: this.paceSeries,
        pointsCount: this.points.length
      };
    }

    _emitTick() {
      if (this.cb.onTick) this.cb.onTick(this.getSnapshot());
    }
  }

  return {
    TrackerEngine,
    formatPace,
    formatClock,
    paceColor,
    haversineMeters
  };
})();
