window.Inkwise = window.Inkwise || {};

Inkwise.Audio = (function () {
  const { Utils, DB } = Inkwise;

  let currentNotebook = null;
  let mediaRecorder = null;
  let audioChunks = [];
  let recording = false;
  let activeClipId = null;
  let recStartMs = 0;
  let timerInterval = null;
  let activeStream = null;

  function init() {
    document.getElementById('btn-rec-start').addEventListener('click', startRecording);
    document.getElementById('btn-rec-stop').addEventListener('click', stopRecording);
  }

  function loadNotebook(nb) {
    stopAll();
    currentNotebook = nb;
    if (!currentNotebook.audioClips) currentNotebook.audioClips = [];
    renderClips();
    const player = document.getElementById('audio-player');
    player.classList.add('hidden');
    player.src = '';
    document.getElementById('audio-rec-timer').textContent = '00:00';
  }

  async function startRecording() {
    if (!currentNotebook || recording) return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      Utils.toast('Microphone recording is not supported in this browser context');
      return;
    }

    try {
      activeStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaRecorder = new MediaRecorder(activeStream);
      audioChunks = [];
      activeClipId = Utils.uid('aud');
      recStartMs = Date.now();
      recording = true;

      mediaRecorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) audioChunks.push(e.data);
      };

      mediaRecorder.onstop = async () => {
        const duration = (Date.now() - recStartMs) / 1000;
        const blob = new Blob(audioChunks, { type: mediaRecorder.mimeType || 'audio/webm' });
        const dataUrl = await Utils.readFileAsDataURL(blob);

        await DB.put('blobs', {
          id: activeClipId,
          notebookId: currentNotebook.id,
          kind: 'audio',
          dataUrl
        });

        const clipNum = (currentNotebook.audioClips?.length || 0) + 1;
        currentNotebook.audioClips.push({
          id: activeClipId,
          name: `Clip ${clipNum}`,
          duration,
          createdAt: Date.now()
        });
        currentNotebook.updatedAt = Date.now();
        await DB.put('notebooks', currentNotebook);

        renderClips();
        playClip(activeClipId, 0, false);
        activeClipId = null;
        Utils.toast('Audio saved & synced with notes');
      };

      mediaRecorder.start(250);
      document.getElementById('btn-rec-start').classList.add('hidden');
      document.getElementById('btn-rec-stop').classList.remove('hidden');

      clearInterval(timerInterval);
      timerInterval = setInterval(() => {
        const elapsed = (Date.now() - recStartMs) / 1000;
        document.getElementById('audio-rec-timer').textContent = Utils.formatTime(elapsed);
      }, 250);

      Utils.toast('Recording audio—strokes you write now will sync!');
    } catch (err) {
      console.error(err);
      recording = false;
      Utils.toast('Microphone permission denied or unavailable');
    }
  }

  function stopRecording() {
    if (!recording) return;
    recording = false;
    clearInterval(timerInterval);
    document.getElementById('btn-rec-start').classList.remove('hidden');
    document.getElementById('btn-rec-stop').classList.add('hidden');

    if (mediaRecorder && mediaRecorder.state !== 'inactive') {
      mediaRecorder.stop();
    }
    if (activeStream) {
      activeStream.getTracks().forEach((t) => t.stop());
      activeStream = null;
    }
  }

  function stopAll() {
    if (recording) stopRecording();
    const player = document.getElementById('audio-player');
    if (player) {
      player.pause();
    }
  }

  function getRecordingTimestamp() {
    if (!recording || !activeClipId) return null;
    return {
      clipId: activeClipId,
      time: Math.max(0, (Date.now() - recStartMs) / 1000)
    };
  }

  function renderClips() {
    const list = document.getElementById('audio-clips-list');
    list.innerHTML = '';
    if (!currentNotebook || !currentNotebook.audioClips) return;

    currentNotebook.audioClips.forEach((clip) => {
      const chip = document.createElement('button');
      chip.className = 'audio-clip-chip';
      chip.innerHTML = `${Utils.svgIcon('play', 11)}<span>${clip.name} (${Utils.formatTime(clip.duration)})</span>`;
      chip.addEventListener('click', () => playClip(clip.id, 0, true));

      const del = document.createElement('span');
      del.innerHTML = Utils.svgIcon('close', 11);
      del.style.display = 'inline-flex';
      del.title = 'Delete Clip';
      del.style.opacity = '0.6';
      del.addEventListener('click', async (e) => {
        e.stopPropagation();
        currentNotebook.audioClips = currentNotebook.audioClips.filter((c) => c.id !== clip.id);
        await DB.put('notebooks', currentNotebook);
        await DB.remove('blobs', clip.id);
        renderClips();
      });

      chip.appendChild(del);
      list.appendChild(chip);
    });
  }

  async function playClip(clipId, startSec = 0, autoPlay = true) {
    const rec = await DB.getById('blobs', clipId);
    if (!rec || !rec.dataUrl) {
      Utils.toast('Audio clip data not found');
      return;
    }
    const player = document.getElementById('audio-player');
    player.classList.remove('hidden');
    if (player.src !== rec.dataUrl) {
      player.src = rec.dataUrl;
    }
    player.onloadedmetadata = () => {
      player.currentTime = Math.min(startSec, player.duration || startSec);
      if (autoPlay) player.play().catch(() => {});
    };
    if (player.readyState >= 1) {
      player.currentTime = Math.min(startSec, player.duration || startSec);
      if (autoPlay) player.play().catch(() => {});
    }
  }

  function jumpToClipTime(clipId, sec) {
    playClip(clipId, sec, true);
    Utils.toast(`Jumped to ${Utils.formatTime(sec)} in audio`);
  }

  return {
    init,
    loadNotebook,
    stopAll,
    getRecordingTimestamp,
    jumpToClipTime
  };
})();
