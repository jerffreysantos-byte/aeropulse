/* ============================================================================
   AeroPulse GPS — Gerador de Card 1080x1350 estilo Strava/Instagram Stories
   ============================================================================ */
window.AeroShareCard = (function () {
  function drawRoundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function renderToCanvas(workout, profile) {
    const W = 1080, H = 1350;
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');
    const isVolt = (profile && profile.theme === 'volt');

    // Background obsidian gradient
    const bg = ctx.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, isVolt ? '#05140E' : '#0B1224');
    bg.addColorStop(0.55, '#060910');
    bg.addColorStop(1, isVolt ? '#040D08' : '#160B10');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    // Ambient glow blobs
    const g1 = ctx.createRadialGradient(220, 260, 20, 220, 260, 440);
    g1.addColorStop(0, isVolt ? 'rgba(200,255,0,0.22)' : 'rgba(255,87,34,0.28)');
    g1.addColorStop(1, 'transparent');
    ctx.fillStyle = g1;
    ctx.fillRect(0, 0, W, H);

    const g2 = ctx.createRadialGradient(880, 620, 20, 880, 620, 460);
    g2.addColorStop(0, isVolt ? 'rgba(16,245,138,0.18)' : 'rgba(56,189,248,0.22)');
    g2.addColorStop(1, 'transparent');
    ctx.fillStyle = g2;
    ctx.fillRect(0, 0, W, H);

    // Header Branding
    const accent = isVolt ? '#C8FF00' : '#FF5722';
    const accent2 = isVolt ? '#10F58A' : '#38BDF8';
    ctx.fillStyle = accent;
    ctx.font = '900 38px "Segoe UI", system-ui, sans-serif';
    ctx.fillText('AEROPULSE', 68, 96);
    ctx.fillStyle = '#FFFFFF';
    ctx.fillText('GPS', 310, 96);

    const modeLabel = workout.mode === 'walk' ? 'CAMINHADA GPS' : (workout.mode === 'bike' ? 'CICLISMO GPS' : 'CORRIDA GPS');
    ctx.fillStyle = '#94A3B8';
    ctx.font = '700 24px "Segoe UI", system-ui, sans-serif';
    ctx.fillText(`${modeLabel}  •  ${workout.dateBr} às ${workout.timeBr}`, 68, 136);

    // Route Container
    const rx = 68, ry = 175, rw = W - 136, rh = 560;
    drawRoundRect(ctx, rx, ry, rw, rh, 38);
    ctx.fillStyle = 'rgba(15, 23, 42, 0.78)';
    ctx.fill();
    ctx.strokeStyle = isVolt ? 'rgba(200,255,0,0.28)' : 'rgba(56,189,248,0.28)';
    ctx.lineWidth = 2.5;
    ctx.stroke();

    // Subtle tactical grid inside route card
    ctx.save();
    drawRoundRect(ctx, rx, ry, rw, rh, 38);
    ctx.clip();
    ctx.strokeStyle = 'rgba(148,163,184,0.08)';
    ctx.lineWidth = 1.5;
    for (let x = rx + 80; x < rx + rw; x += 80) {
      ctx.beginPath(); ctx.moveTo(x, ry); ctx.lineTo(x, ry + rh); ctx.stroke();
    }
    for (let y = ry + 80; y < ry + rh; y += 80) {
      ctx.beginPath(); ctx.moveTo(rx, y); ctx.lineTo(rx + rw, y); ctx.stroke();
    }

    // Draw GPS Route Polyline
    const pts = workout.points || [];
    if (pts.length >= 2) {
      let minLat = Infinity, maxLat = -Infinity, minLng = Infinity, maxLng = -Infinity;
      pts.forEach((p) => {
        if (p[0] < minLat) minLat = p[0];
        if (p[0] > maxLat) maxLat = p[0];
        if (p[1] < minLng) minLng = p[1];
        if (p[1] > maxLng) maxLng = p[1];
      });
      const pad = 74;
      const latSpan = Math.max(0.0004, maxLat - minLat);
      const lngSpan = Math.max(0.0004, maxLng - minLng);
      const scale = Math.min((rw - pad * 2) / lngSpan, (rh - pad * 2) / latSpan);
      const cx = rx + rw / 2;
      const cy = ry + rh / 2;
      const midLat = (minLat + maxLat) / 2;
      const midLng = (minLng + maxLng) / 2;

      const proj = (p) => [
        cx + (p[1] - midLng) * scale,
        cy - (p[0] - midLat) * scale
      ];

      // Glow pass
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (let i = 1; i < pts.length; i++) {
        const a = proj(pts[i - 1]);
        const b = proj(pts[i]);
        const c = isVolt ? '#C8FF00' : (pts[i][2] || accent);
        ctx.beginPath();
        ctx.moveTo(a[0], a[1]);
        ctx.lineTo(b[0], b[1]);
        ctx.strokeStyle = c;
        ctx.globalAlpha = 0.28;
        ctx.lineWidth = 22;
        ctx.stroke();

        ctx.globalAlpha = 1;
        ctx.lineWidth = 9;
        ctx.stroke();
      }

      // Start & End pins
      const st = proj(pts[0]);
      const en = proj(pts[pts.length - 1]);
      ctx.fillStyle = '#10B981';
      ctx.beginPath(); ctx.arc(st[0], st[1], 14, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = '#FFF'; ctx.lineWidth = 5; ctx.stroke();

      ctx.fillStyle = accent;
      ctx.beginPath(); ctx.arc(en[0], en[1], 16, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = '#FFF'; ctx.lineWidth = 5; ctx.stroke();
    } else {
      ctx.fillStyle = '#64748B';
      ctx.font = '700 28px "Segoe UI", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Trajeto GPS registrado', rx + rw / 2, ry + rh / 2);
      ctx.textAlign = 'left';
    }
    ctx.restore();

    // Hero Distance
    ctx.fillStyle = '#94A3B8';
    ctx.font = '800 24px "Segoe UI", sans-serif';
    ctx.fillText('DISTÂNCIA PERCORRIDA', 68, 804);

    ctx.fillStyle = '#FFFFFF';
    ctx.font = '900 132px "Segoe UI", sans-serif';
    const kmStr = (workout.distanceKm || 0).toFixed(2).replace('.', ',');
    ctx.fillText(kmStr, 64, 932);
    const kmW = ctx.measureText(kmStr).width;
    ctx.fillStyle = accent;
    ctx.font = '900 48px "Segoe UI", sans-serif';
    ctx.fillText('KM', 76 + kmW, 932);

    // 4 Stat Cards Grid
    const stats = [
      { lbl: 'RITMO MÉDIO', val: window.AeroTracker.formatPace(workout.avgPaceSec) + ' /km', col: accent },
      { lbl: 'PASSOS', val: (workout.steps || 0).toLocaleString('pt-BR'), col: accent2 },
      { lbl: 'TEMPO ATIVO', val: window.AeroTracker.formatClock(workout.durationSec), col: '#FFFFFF' },
      { lbl: 'CALORIAS / ELEV.', val: `${workout.kcal || 0} kcal • +${workout.elevationGainM || 0}m`, col: '#FBBF24' }
    ];
    const cardW = (W - 136 - 24) / 2;
    const cardH = 128;
    stats.forEach((st, i) => {
      const col = i % 2;
      const row = Math.floor(i / 2);
      const cx = 68 + col * (cardW + 24);
      const cy = 978 + row * (cardH + 22);
      drawRoundRect(ctx, cx, cy, cardW, cardH, 24);
      ctx.fillStyle = 'rgba(255,255,255,0.05)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.1)';
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.fillStyle = '#94A3B8';
      ctx.font = '800 21px "Segoe UI", sans-serif';
      ctx.fillText(st.lbl, cx + 26, cy + 44);
      ctx.fillStyle = st.col;
      ctx.font = '900 42px "Segoe UI", sans-serif';
      ctx.fillText(st.val, cx + 26, cy + 100);
    });

    // Footer Athlete Name
    ctx.fillStyle = '#64748B';
    ctx.font = '700 23px "Segoe UI", sans-serif';
    ctx.fillText(`Atleta: ${(profile && profile.name) || 'Atleta'}  •  AeroPulse GPS Pro`, 68, 1306);

    return canvas;
  }

  async function shareOrDownload(workout, profile, onDone) {
    const canvas = renderToCanvas(workout, profile);
    const fname = `AeroPulse_${(workout.dateIso || 'treino')}_${workout.distanceKm}km.png`;
    canvas.toBlob(async (blob) => {
      if (!blob) return;
      try {
        const file = new File([blob], fname, { type: 'image/png' });
        if (navigator.canShare && navigator.canShare({ files: [file] })) {
          await navigator.share({
            title: 'Meu Treino — AeroPulse GPS',
            text: `🏃 ${workout.distanceKm.toFixed(2).replace('.', ',')} km • 👟 ${(workout.steps || 0).toLocaleString('pt-BR')} passos • ⚡ ${window.AeroTracker.formatPace(workout.avgPaceSec)}/km`,
            files: [file]
          });
          if (onDone) onDone('Card compartilhado!');
          return;
        }
      } catch {}
      // Fallback: download PNG
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fname;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      if (onDone) onDone('📸 Imagem do treino salva! Pode postar no WhatsApp/Instagram.');
    }, 'image/png');
  }

  return { renderToCanvas, shareOrDownload };
})();
