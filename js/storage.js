/* ============================================================================
   AeroPulse GPS — Armazenamento Local, Estatísticas, Conquistas & Metas
   ============================================================================ */
window.AeroStorage = (function () {
  const KEY_PROFILE = 'aeropulse_profile_v1';
  const KEY_WORKOUTS = 'aeropulse_workouts_v1';

  const DEFAULT_PROFILE = {
    name: 'Atleta',
    weightKg: 78,
    heightCm: 175,
    dailyStepGoal: 10000,
    dailyKmGoal: 5.0,
    dailyKcalGoal: 450,
    theme: 'coral', // 'coral' (AeroStride Pro) | 'volt' (PulseTrack Ultra)
    voiceCoach: true,
    mapStyle: 'satellite', // 'satellite' | 'dark' | 'light'
    defaultMode: 'run' // 'walk' | 'run' | 'bike'
  };

  function loadProfile() {
    try {
      const raw = localStorage.getItem(KEY_PROFILE);
      if (!raw) return { ...DEFAULT_PROFILE };
      return { ...DEFAULT_PROFILE, ...JSON.parse(raw) };
    } catch {
      return { ...DEFAULT_PROFILE };
    }
  }

  function saveProfile(profile) {
    const merged = { ...loadProfile(), ...profile };
    try { localStorage.setItem(KEY_PROFILE, JSON.stringify(merged)); } catch {}
    return merged;
  }

  function loadWorkouts() {
    try {
      const raw = localStorage.getItem(KEY_WORKOUTS);
      const arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr : [];
    } catch {
      return [];
    }
  }

  function saveWorkout(workout) {
    const list = loadWorkouts();
    list.unshift(workout);
    if (list.length > 200) list.length = 200;
    try { localStorage.setItem(KEY_WORKOUTS, JSON.stringify(list)); } catch {}
    return list;
  }

  function deleteWorkout(id) {
    const list = loadWorkouts().filter((w) => w.id !== id);
    try { localStorage.setItem(KEY_WORKOUTS, JSON.stringify(list)); } catch {}
    return list;
  }

  function isoDateLocal(d) {
    const dt = d ? new Date(d) : new Date();
    const y = dt.getFullYear();
    const m = String(dt.getMonth() + 1).padStart(2, '0');
    const day = String(dt.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function computeSummary(workouts) {
    const today = isoDateLocal(new Date());
    const todayW = workouts.filter((w) => w.dateIso === today);

    const todayKm = todayW.reduce((s, w) => s + (w.distanceKm || 0), 0);
    const todaySteps = todayW.reduce((s, w) => s + (w.steps || 0), 0);
    const todayKcal = todayW.reduce((s, w) => s + (w.kcal || 0), 0);
    const todaySec = todayW.reduce((s, w) => s + (w.durationSec || 0), 0);

    // Semana atual (Seg -> Dom)
    const now = new Date();
    const dow = (now.getDay() + 6) % 7; // 0 = Seg, 6 = Dom
    const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - dow);
    const dayLabels = ['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom'];
    const weekDays = [];
    let thisWeekKm = 0;
    let thisWeekSteps = 0;

    for (let i = 0; i < 7; i++) {
      const d = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + i);
      const iso = isoDateLocal(d);
      const dw = workouts.filter((w) => w.dateIso === iso);
      const km = dw.reduce((s, w) => s + (w.distanceKm || 0), 0);
      const steps = dw.reduce((s, w) => s + (w.steps || 0), 0);
      thisWeekKm += km;
      thisWeekSteps += steps;
      weekDays.push({
        label: dayLabels[i],
        iso,
        km,
        steps,
        active: dw.length > 0,
        isToday: iso === today
      });
    }

    // Semana anterior para comparativo %
    const prevMon = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() - 7);
    let prevWeekKm = 0;
    for (let i = 0; i < 7; i++) {
      const d = new Date(prevMon.getFullYear(), prevMon.getMonth(), prevMon.getDate() + i);
      const iso = isoDateLocal(d);
      prevWeekKm += workouts.filter((w) => w.dateIso === iso).reduce((s, w) => s + (w.distanceKm || 0), 0);
    }
    const weekDeltaPct = prevWeekKm > 0 ? Math.round(((thisWeekKm - prevWeekKm) / prevWeekKm) * 100) : null;

    // Sequência de dias seguidos (streak)
    const activeDates = new Set(workouts.map((w) => w.dateIso));
    let streak = 0;
    const cursor = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    if (!activeDates.has(isoDateLocal(cursor))) {
      cursor.setDate(cursor.getDate() - 1);
    }
    while (activeDates.has(isoDateLocal(cursor))) {
      streak++;
      cursor.setDate(cursor.getDate() - 1);
    }

    // Totais históricos e recordes
    const totalKm = workouts.reduce((s, w) => s + (w.distanceKm || 0), 0);
    const totalSteps = workouts.reduce((s, w) => s + (w.steps || 0), 0);
    const maxRunKm = workouts.reduce((m, w) => Math.max(m, w.distanceKm || 0), 0);
    const maxDaySteps = Math.max(todaySteps, ...weekDays.map((d) => d.steps));
    const bestPaceSec = workouts.reduce((best, w) => {
      if (w.distanceKm >= 1 && w.avgPaceSec > 0 && w.avgPaceSec < best) return w.avgPaceSec;
      return best;
    }, Infinity);

    const achievements = [
      { id: 'first', icon: '👟', title: 'Primeiro Passo', desc: 'Concluir 1 treino GPS', unlocked: workouts.length >= 1, prog: Math.min(100, workouts.length * 100) },
      { id: '5k', icon: '🏅', title: '5K Concluído', desc: 'Percorrer 5 km em um treino', unlocked: maxRunKm >= 5, prog: Math.min(100, Math.round((maxRunKm / 5) * 100)) },
      { id: '10k', icon: '🏆', title: '10K Pro', desc: 'Percorrer 10 km em um treino', unlocked: maxRunKm >= 10, prog: Math.min(100, Math.round((maxRunKm / 10) * 100)) },
      { id: 'steps10k', icon: '⚡', title: '10.000 Passos', desc: 'Bater 10k passos no dia', unlocked: maxDaySteps >= 10000, prog: Math.min(100, Math.round((maxDaySteps / 10000) * 100)) },
      { id: 'streak3', icon: '🔥', title: 'Fogo 3 Dias', desc: '3 dias seguidos treinando', unlocked: streak >= 3, prog: Math.min(100, Math.round((streak / 3) * 100)) },
      { id: 'maratona', icon: '👑', title: 'Maratonista 42K', desc: 'Acumular 42 km totais', unlocked: totalKm >= 42, prog: Math.min(100, Math.round((totalKm / 42) * 100)) }
    ];

    return {
      todayKm, todaySteps, todayKcal, todaySec,
      weekDays, thisWeekKm, thisWeekSteps, weekDeltaPct,
      streak, totalKm, totalSteps, maxRunKm,
      bestPaceSec: bestPaceSec === Infinity ? null : bestPaceSec,
      achievements
    };
  }

  return {
    DEFAULT_PROFILE,
    loadProfile,
    saveProfile,
    loadWorkouts,
    saveWorkout,
    deleteWorkout,
    isoDateLocal,
    computeSummary
  };
})();
