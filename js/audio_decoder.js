(function (global) {
  'use strict';

  const TARGET_SAMPLE_RATE = 22050;
  const MAX_FILE_SIZE_MB = 100;
  const MAX_FILE_SIZE_BYTES = MAX_FILE_SIZE_MB * 1024 * 1024;
  const MAX_DURATION_SECONDS = 600.0; // 10분

  class MediaValidationError extends Error {
    constructor(message) {
      super(message);
      this.name = 'MediaValidationError';
    }
  }

  function formatDurationKorean(seconds) {
    const totalSec = Math.max(0, Math.round(Number(seconds) || 0));
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    if (mins > 0 && secs > 0) {
      return mins + '분 ' + secs + '초';
    }
    if (mins > 0) {
      return mins + '분';
    }
    return secs + '초';
  }

  function mixToMono(audioBuffer) {
    const numChannels = audioBuffer.numberOfChannels;
    const length = audioBuffer.length;
    if (numChannels <= 0 || length <= 0) {
      return new Float32Array(0);
    }
    if (numChannels === 1) {
      return new Float32Array(audioBuffer.getChannelData(0));
    }
    const mono = new Float32Array(length);
    const scale = 1.0 / numChannels;
    for (let ch = 0; ch < numChannels; ch++) {
      const data = audioBuffer.getChannelData(ch);
      for (let i = 0; i < length; i++) {
        mono[i] += data[i] * scale;
      }
    }
    return mono;
  }

  function resampleMonoLinearFiltered(mono, srcRate, dstRate) {
    if (srcRate === dstRate || mono.length === 0) {
      return mono;
    }
    const ratio = srcRate / dstRate;
    const dstLen = Math.max(1, Math.round(mono.length / ratio));
    const out = new Float32Array(dstLen);

    if (ratio > 1.0) {
      // 다운샘플링: 앤티앨리어싱을 위한 대칭 삼각(Bartlett) 커널 적분
      const halfWidth = Math.max(1.0, ratio);
      const srcLen = mono.length;
      for (let i = 0; i < dstLen; i++) {
        const center = i * ratio;
        const left = Math.max(0, Math.floor(center - halfWidth));
        const right = Math.min(srcLen - 1, Math.ceil(center + halfWidth));
        let acc = 0.0;
        let wSum = 0.0;
        for (let j = left; j <= right; j++) {
          const dist = Math.abs(j - center) / halfWidth;
          if (dist < 1.0) {
            const w = 1.0 - dist;
            acc += mono[j] * w;
            wSum += w;
          }
        }
        out[i] = wSum > 0.0 ? acc / wSum : 0.0;
      }
      return out;
    }

    // 업샘플링: 선형 보간
    const srcLast = mono.length - 1;
    for (let i = 0; i < dstLen; i++) {
      const pos = i * ratio;
      const idx = Math.floor(pos);
      const frac = pos - idx;
      const s0 = mono[idx <= srcLast ? idx : srcLast];
      const s1 = mono[idx + 1 <= srcLast ? idx + 1 : srcLast];
      out[i] = s0 + (s1 - s0) * frac;
    }
    return out;
  }

  async function resampleToTargetMono(audioBuffer, targetRate) {
    const srcRate = audioBuffer.sampleRate;
    const duration = audioBuffer.duration;
    const targetLen = Math.max(1, Math.round(duration * targetRate));

    if (srcRate === targetRate) {
      return mixToMono(audioBuffer);
    }

    const OfflineCtx = global.OfflineAudioContext || global.webkitOfflineAudioContext;
    if (typeof OfflineCtx === 'function') {
      try {
        const offline = new OfflineCtx(1, targetLen, targetRate);
        const source = offline.createBufferSource();
        source.buffer = audioBuffer;
        source.connect(offline.destination);
        source.start(0);
        const rendered = await offline.startRendering();
        const ch0 = rendered.getChannelData(0);
        if (ch0 && ch0.length > 0) {
          return new Float32Array(ch0);
        }
      } catch (e) {
        // 일부 모바일/구형 브라우저에서 22050Hz OfflineAudioContext 미지원 시 폴백 사용
      }
    }

    const mono = mixToMono(audioBuffer);
    return resampleMonoLinearFiltered(mono, srcRate, targetRate);
  }

  function decodeAudioDataCompat(audioCtx, arrayBuffer) {
    return new Promise(function (resolve, reject) {
      let settled = false;
      const onSuccess = function (decoded) {
        if (!settled) {
          settled = true;
          resolve(decoded);
        }
      };
      const onError = function (err) {
        if (!settled) {
          settled = true;
          reject(err || new Error('오디오 디코딩 실패'));
        }
      };
      try {
        const maybePromise = audioCtx.decodeAudioData(arrayBuffer, onSuccess, onError);
        if (maybePromise && typeof maybePromise.then === 'function') {
          maybePromise.then(onSuccess, onError);
        }
      } catch (err) {
        onError(err);
      }
    });
  }

  function checkAudioHasSignal(samples) {
    let maxAbs = 0.0;
    const step = Math.max(1, Math.floor(samples.length / 20000));
    for (let i = 0; i < samples.length; i += step) {
      const v = Math.abs(samples[i]);
      if (v > maxAbs) {
        maxAbs = v;
        if (maxAbs > 1e-5) {
          return true;
        }
      }
    }
    return maxAbs > 1e-5;
  }

  async function decodeMediaFile(file, onProgress) {
    if (!file) {
      throw new MediaValidationError('첨부된 파일을 찾을 수 없습니다.');
    }
    if (file.size <= 0) {
      throw new MediaValidationError(
        '파일 내용이 비어 있습니다. 올바른 음악 또는 동영상 파일을 첨부해 주세요.'
      );
    }
    if (file.size > MAX_FILE_SIZE_BYTES) {
      const sizeMb = (file.size / (1024 * 1024)).toFixed(1);
      throw new MediaValidationError(
        '파일 용량이 제한(' + MAX_FILE_SIZE_MB + 'MB)을 초과했습니다. (현재: ' +
          sizeMb + 'MB) ' + MAX_FILE_SIZE_MB + 'MB 이하의 음악 또는 동영상 파일을 첨부해 주세요.'
      );
    }

    if (typeof onProgress === 'function') {
      onProgress('첨부한 파일에서 오디오 데이터를 읽고 있습니다...');
    }

    let arrayBuffer;
    try {
      arrayBuffer = await file.arrayBuffer();
    } catch (err) {
      throw new MediaValidationError(
        '파일을 읽을 수 없습니다. 파일 권한이나 상태를 확인한 뒤 다시 시도해 주세요.'
      );
    }

    const OfflineCtx = global.OfflineAudioContext || global.webkitOfflineAudioContext;
    const AudioCtx = global.AudioContext || global.webkitAudioContext;
    if (typeof OfflineCtx !== 'function' && typeof AudioCtx !== 'function') {
      throw new MediaValidationError(
        '이 브라우저에서는 오디오 분석 기능(Web Audio API)을 지원하지 않습니다. 최신 브라우저로 다시 시도해 주세요.'
      );
    }

    let liveAudioCtx = null;
    let decoded = null;
    try {
      // OfflineAudioContext 우선 사용: 실제 오디오 출력 장치를 열지 않아 보이스오버 음성 출력과 충돌하지 않음
      let decodeCtx = null;
      if (typeof OfflineCtx === 'function') {
        try {
          decodeCtx = new OfflineCtx(1, 1, TARGET_SAMPLE_RATE);
        } catch (e) {
          decodeCtx = null;
        }
      }
      if (!decodeCtx && typeof AudioCtx === 'function') {
        liveAudioCtx = new AudioCtx();
        decodeCtx = liveAudioCtx;
      }
      decoded = await decodeAudioDataCompat(decodeCtx, arrayBuffer);
    } catch (err) {
      throw new MediaValidationError(
        '파일에서 소리를 추출할 수 없습니다. 브라우저가 지원하는 음악 또는 동영상 파일인지, 오디오가 포함되어 있는지 확인해 주세요.'
      );
    } finally {
      if (liveAudioCtx && typeof liveAudioCtx.close === 'function') {
        try {
          const closeRes = liveAudioCtx.close();
          if (closeRes && typeof closeRes.catch === 'function') {
            closeRes.catch(function () {});
          }
        } catch (e) {
          // 무시
        }
      }
    }

    if (!decoded || decoded.numberOfChannels <= 0 || decoded.length <= 0) {
      throw new MediaValidationError(
        '이 파일에는 소리(오디오)가 들어있지 않습니다. 음악이 포함된 파일을 첨부해 주세요.'
      );
    }

    const duration = Number(decoded.duration) || (decoded.length / (decoded.sampleRate || TARGET_SAMPLE_RATE));
    if (!Number.isFinite(duration) || duration < 1.0) {
      throw new MediaValidationError('파일 길이가 너무 짧아 코드 진행을 분석할 수 없습니다.');
    }

    if (duration > MAX_DURATION_SECONDS + 0.5) {
      const limitStr = formatDurationKorean(MAX_DURATION_SECONDS);
      const curStr = formatDurationKorean(duration);
      throw new MediaValidationError(
        '파일 길이가 제한(' + limitStr + ')을 초과했습니다. (현재: 약 ' + curStr + ') ' +
          limitStr + ' 이하의 음악 또는 동영상 파일을 첨부해 주세요.'
      );
    }

    if (typeof onProgress === 'function') {
      onProgress('오디오를 분석용 형식(22050Hz 모노)으로 변환하고 있습니다...');
    }

    const samples = await resampleToTargetMono(decoded, TARGET_SAMPLE_RATE);
    if (!samples || samples.length < TARGET_SAMPLE_RATE) {
      throw new MediaValidationError('파일 길이가 너무 짧아 코드 진행을 분석할 수 없습니다.');
    }

    if (!checkAudioHasSignal(samples)) {
      throw new MediaValidationError(
        '소리 크기가 감지되지 않는 무음 파일입니다. 음악이 포함된 파일을 첨부해 주세요.'
      );
    }

    return {
      samples: samples,
      sampleRate: TARGET_SAMPLE_RATE,
      duration: samples.length / TARGET_SAMPLE_RATE,
      originalSampleRate: decoded.sampleRate,
      originalChannels: decoded.numberOfChannels,
    };
  }

  global.ChordCaptureAudio = {
    TARGET_SAMPLE_RATE: TARGET_SAMPLE_RATE,
    MAX_FILE_SIZE_MB: MAX_FILE_SIZE_MB,
    MAX_FILE_SIZE_BYTES: MAX_FILE_SIZE_BYTES,
    MAX_DURATION_SECONDS: MAX_DURATION_SECONDS,
    MediaValidationError: MediaValidationError,
    formatDurationKorean: formatDurationKorean,
    mixToMono: mixToMono,
    resampleMonoLinearFiltered: resampleMonoLinearFiltered,
    decodeMediaFile: decodeMediaFile,
  };
})(typeof self !== 'undefined' ? self : window);
