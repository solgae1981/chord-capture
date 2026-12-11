(function (global) {
  'use strict';

  const DEFAULT_SR = 22050;
  const DEFAULT_HOP_LENGTH = 512;
  const DEFAULT_N_FFT = 2048;
  const C1_HZ = 32.70319566257483; // MIDI 24 (C1)
  const C7_HZ = C1_HZ * 64.0;      // MIDI 96 (C7 = 2093.0045 Hz)

  // 캐시된 FFT 플랜
  const _fftCache = Object.create(null);

  function getFFTPlan(n) {
    if (_fftCache[n]) {
      return _fftCache[n];
    }
    if ((n & (n - 1)) !== 0 || n < 2) {
      throw new Error('FFT 크기는 2의 거듭제곱이어야 합니다: ' + n);
    }
    const bits = Math.round(Math.log2(n));
    const bitRev = new Uint32Array(n);
    for (let i = 0; i < n; i++) {
      let x = i;
      let r = 0;
      for (let b = 0; b < bits; b++) {
        r = (r << 1) | (x & 1);
        x >>= 1;
      }
      bitRev[i] = r;
    }
    const half = n >> 1;
    const cosTable = new Float64Array(half);
    const sinTable = new Float64Array(half);
    const twoPiOverN = (2.0 * Math.PI) / n;
    for (let i = 0; i < half; i++) {
      const angle = twoPiOverN * i;
      cosTable[i] = Math.cos(angle);
      sinTable[i] = -Math.sin(angle);
    }
    const plan = { n: n, bitRev: bitRev, cosTable: cosTable, sinTable: sinTable };
    _fftCache[n] = plan;
    return plan;
  }

  function fftInPlace(re, im, plan) {
    const n = plan.n;
    const bitRev = plan.bitRev;
    const cosTable = plan.cosTable;
    const sinTable = plan.sinTable;

    for (let i = 0; i < n; i++) {
      const j = bitRev[i];
      if (j > i) {
        const tr = re[i];
        re[i] = re[j];
        re[j] = tr;
        const ti = im[i];
        im[i] = im[j];
        im[j] = ti;
      }
    }

    for (let size = 2; size <= n; size <<= 1) {
      const halfSize = size >> 1;
      const step = n / size;
      for (let i = 0; i < n; i += size) {
        let tableIdx = 0;
        for (let j = i; j < i + halfSize; j++) {
          const k = j + halfSize;
          const wr = cosTable[tableIdx];
          const wi = sinTable[tableIdx];
          const tr = wr * re[k] - wi * im[k];
          const ti = wr * im[k] + wi * re[k];
          re[k] = re[j] - tr;
          im[k] = im[j] - ti;
          re[j] += tr;
          im[j] += ti;
          tableIdx += step;
        }
      }
    }
  }

  function buildPeriodicHann(n) {
    const win = new Float64Array(n);
    const factor = (2.0 * Math.PI) / n;
    for (let i = 0; i < n; i++) {
      win[i] = 0.5 * (1.0 - Math.cos(factor * i));
    }
    return win;
  }

  function reflectIndex(idx, len) {
    if (len <= 1) {
      return 0;
    }
    let i = idx;
    while (i < 0 || i >= len) {
      if (i < 0) {
        i = -i;
      }
      if (i >= len) {
        i = 2 * len - 2 - i;
      }
    }
    return i;
  }

  // 슬래니(Slaney) Mel 스케일 변환 (librosa 기본값 htk=False 일치)
  function hzToMelSlaney(hz) {
    const fSp = 200.0 / 3.0;
    const minLogHz = 1000.0;
    const minLogMel = minLogHz / fSp;
    const logStep = Math.log(6.4) / 27.0;
    if (hz >= minLogHz) {
      return minLogMel + Math.log(hz / minLogHz) / logStep;
    }
    return hz / fSp;
  }

  function melToHzSlaney(mel) {
    const fSp = 200.0 / 3.0;
    const minLogHz = 1000.0;
    const minLogMel = minLogHz / fSp;
    const logStep = Math.log(6.4) / 27.0;
    if (mel >= minLogMel) {
      return minLogHz * Math.exp(logStep * (mel - minLogMel));
    }
    return fSp * mel;
  }

  function buildMelFilterbank(sr, nFft, nMels, fMin, fMax) {
    const nBins = (nFft >> 1) + 1;
    const nyquist = sr * 0.5;
    const hi = Math.min(fMax, nyquist);
    const lo = Math.max(0.0, fMin);

    const melLo = hzToMelSlaney(lo);
    const melHi = hzToMelSlaney(hi);
    const melPoints = new Float64Array(nMels + 2);
    for (let i = 0; i < nMels + 2; i++) {
      melPoints[i] = melToHzSlaney(melLo + ((melHi - melLo) * i) / (nMels + 1));
    }

    const binFreqs = new Float64Array(nBins);
    const binHz = sr / nFft;
    for (let k = 0; k < nBins; k++) {
      binFreqs[k] = k * binHz;
    }

    // 희소 필터뱅크 배열: 각 밴드별 { start, weights }
    const bands = new Array(nMels);
    for (let m = 0; m < nMels; m++) {
      const fLeft = melPoints[m];
      const fCenter = melPoints[m + 1];
      const fRight = melPoints[m + 2];
      const enorm = 2.0 / Math.max(fRight - fLeft, 1e-8);

      let start = -1;
      const wList = [];
      for (let k = 0; k < nBins; k++) {
        const f = binFreqs[k];
        let w = 0.0;
        if (f > fLeft && f <= fCenter && fCenter > fLeft) {
          w = (f - fLeft) / (fCenter - fLeft);
        } else if (f > fCenter && f < fRight && fRight > fCenter) {
          w = (fRight - f) / (fRight - fCenter);
        }
        if (w > 0.0) {
          if (start === -1) {
            start = k;
          }
          wList.push(w * enorm);
        } else if (start !== -1) {
          break;
        }
      }
      if (start === -1) {
        // 매우 좁은 저음 밴드(30~250Hz)가 FFT 빈 사이에 걸릴 때 가장 가까운 빈에 할당
        const nearest = Math.min(nBins - 1, Math.max(0, Math.round(fCenter / binHz)));
        start = nearest;
        wList.push(1.0);
      }
      bands[m] = { start: start, weights: Float32Array.from(wList) };
    }
    return bands;
  }

  // 고속 1D 중앙값 필터 (행/열 공용, reflect 경계 처리)
  function medianFilter1DStrided(src, dst, length, stride, offset, kernelSize, buf) {
    const half = kernelSize >> 1;
    for (let i = 0; i < length; i++) {
      for (let k = 0; k < kernelSize; k++) {
        const idx = reflectIndex(i + k - half, length);
        const val = src[offset + idx * stride];
        // 삽입 정렬 (작은 홀수 커널 9, 17에서 매우 빠름)
        let pos = k;
        while (pos > 0 && buf[pos - 1] > val) {
          buf[pos] = buf[pos - 1];
          pos--;
        }
        buf[pos] = val;
      }
      dst[offset + i * stride] = buf[half];
    }
  }

  function medianFilterRows(mat, nRows, nCols, kernelSize) {
    const out = new Float32Array(nRows * nCols);
    const buf = new Float32Array(kernelSize);
    for (let r = 0; r < nRows; r++) {
      medianFilter1DStrided(mat, out, nCols, 1, r * nCols, kernelSize, buf);
    }
    return out;
  }

  function medianFilterCols(mat, nRows, nCols, kernelSize) {
    const out = new Float32Array(nRows * nCols);
    const buf = new Float32Array(kernelSize);
    for (let c = 0; c < nCols; c++) {
      medianFilter1DStrided(mat, out, nRows, nCols, c, kernelSize, buf);
    }
    return out;
  }

  // Mel 스펙트로그램 기반 어택 강도(onset_strength) 계산
  function computeOnsetStrengthFromMel(melPower, nBands, nFrames) {
    const onset = new Float64Array(nFrames);
    if (nFrames <= 1 || nBands <= 0) {
      return onset;
    }

    let refMax = 1e-10;
    const total = nBands * nFrames;
    for (let i = 0; i < total; i++) {
      if (melPower[i] > refMax) {
        refMax = melPower[i];
      }
    }

    const invRef = 1.0 / refMax;
    const minRatio = 1e-8; // -80 dB floor
    const prevDb = new Float64Array(nBands);
    for (let b = 0; b < nBands; b++) {
      const ratio = Math.max(melPower[b * nFrames] * invRef, minRatio);
      prevDb[b] = 10.0 * Math.log10(ratio);
    }

    const invBands = 1.0 / nBands;
    for (let t = 1; t < nFrames; t++) {
      let sumPosDiff = 0.0;
      for (let b = 0; b < nBands; b++) {
        const ratio = Math.max(melPower[b * nFrames + t] * invRef, minRatio);
        const curDb = 10.0 * Math.log10(ratio);
        const diff = curDb - prevDb[b];
        if (diff > 0.0) {
          sumPosDiff += diff;
        }
        prevDb[b] = curDb;
      }
      onset[t] = sumPosDiff * invBands;
    }
    return onset;
  }

  // 단일 패스 STFT -> RMS, 전체 Mel(128), 저음 Mel(16, 30~250Hz), Mel-HPSS(타악기 성분 비율 및 어택)
  function computeStftAndOnsetFeatures(y, sr, nFft, hopLength) {
    const nSamples = y.length;
    const nFrames = Math.floor(nSamples / hopLength) + 1;
    const halfFft = nFft >> 1;
    const nBins = halfFft + 1;

    const plan = getFFTPlan(nFft);
    const hann = buildPeriodicHann(nFft);
    const mel128Bank = buildMelFilterbank(sr, nFft, 128, 0.0, sr * 0.5);
    const melLow16Bank = buildMelFilterbank(sr, nFft, 16, 30.0, 250.0);

    const rms = new Float64Array(nFrames);
    const mel128 = new Float32Array(128 * nFrames);
    const melLow16 = new Float32Array(16 * nFrames);

    const re = new Float64Array(nFft);
    const im = new Float64Array(nFft);
    const power = new Float64Array(nBins);

    for (let t = 0; t < nFrames; t++) {
      const center = t * hopLength;
      const start = center - halfFft;
      let energySum = 0.0;

      for (let i = 0; i < nFft; i++) {
        const sIdx = start + i;
        let sample = 0.0;
        if (sIdx >= 0 && sIdx < nSamples) {
          sample = y[sIdx];
        } else {
          sample = y[reflectIndex(sIdx, nSamples)];
        }
        energySum += sample * sample;
        re[i] = sample * hann[i];
        im[i] = 0.0;
      }

      rms[t] = Math.sqrt(energySum / nFft);

      fftInPlace(re, im, plan);
      for (let k = 0; k < nBins; k++) {
        power[k] = re[k] * re[k] + im[k] * im[k];
      }

      for (let m = 0; m < 128; m++) {
        const band = mel128Bank[m];
        const w = band.weights;
        const bStart = band.start;
        let acc = 0.0;
        for (let j = 0; j < w.length; j++) {
          acc += power[bStart + j] * w[j];
        }
        mel128[m * nFrames + t] = acc;
      }

      for (let m = 0; m < 16; m++) {
        const band = melLow16Bank[m];
        const w = band.weights;
        const bStart = band.start;
        let acc = 0.0;
        for (let j = 0; j < w.length; j++) {
          acc += power[bStart + j] * w[j];
        }
        melLow16[m * nFrames + t] = acc;
      }
    }

    // 전체/저음 어택 강도
    const onsetEnv = computeOnsetStrengthFromMel(mel128, 128, nFrames);
    const lowOnsetEnv = computeOnsetStrengthFromMel(melLow16, 16, nFrames);

    // Mel 영역 HPSS (메모리 절약 및 고속 타악기 성분 분리)
    const melMag = new Float32Array(128 * nFrames);
    for (let i = 0; i < melMag.length; i++) {
      melMag[i] = Math.sqrt(mel128[i]);
    }
    const hMel = medianFilterRows(melMag, 128, nFrames, 17);
    const pMel = medianFilterCols(melMag, 128, nFrames, 17);

    const melPerc = new Float32Array(128 * nFrames);
    let totalMelPower = 0.0;
    let percMelPower = 0.0;
    for (let i = 0; i < mel128.length; i++) {
      const h2 = hMel[i] * hMel[i];
      const p2 = pMel[i] * pMel[i];
      const denom = h2 + p2 + 1e-12;
      const mp = p2 / denom;
      const pp = mel128[i] * mp * mp;
      melPerc[i] = pp;
      totalMelPower += mel128[i];
      percMelPower += pp;
    }

    const percOnsetEnv = computeOnsetStrengthFromMel(melPerc, 128, nFrames);
    const percRatio = totalMelPower > 1e-12 ? (percMelPower / totalMelPower) : 0.0;

    return {
      nFrames: nFrames,
      rms: rms,
      onsetEnv: onsetEnv,
      lowOnsetEnv: lowOnsetEnv,
      percOnsetEnv: percOnsetEnv,
      percRatio: percRatio,
    };
  }

  // 제로 위상 대칭 FIR 저역통과 필터 + 2배 다운샘플링 (CQT 옥타브 데시메이션용)
  function buildDecimationLowpass(taps) {
    // Blackman 창 적용 Sinc 저역통과 필터 (차단주파수 0.43 * Nyquist)
    const kernel = new Float64Array(taps);
    const half = (taps - 1) >> 1;
    const fc = 0.215; // fs 기준 정규화 차단주파수 (Nyquist=0.5의 43%)
    let sum = 0.0;
    for (let i = 0; i < taps; i++) {
      const m = i - half;
      const sinc = m === 0 ? 2.0 * fc : Math.sin(2.0 * Math.PI * fc * m) / (Math.PI * m);
      const frac = i / (taps - 1);
      const blackman = 0.42 - 0.5 * Math.cos(2.0 * Math.PI * frac) + 0.08 * Math.cos(4.0 * Math.PI * frac);
      kernel[i] = sinc * blackman;
      sum += kernel[i];
    }
    for (let i = 0; i < taps; i++) {
      kernel[i] /= sum;
    }
    return kernel;
  }

  const DECIM_LP_KERNEL = buildDecimationLowpass(31);

  function decimateBy2(signal) {
    const n = signal.length;
    const outLen = Math.ceil(n / 2);
    const out = new Float32Array(outLen);
    const kLen = DECIM_LP_KERNEL.length;
    const half = kLen >> 1;

    for (let i = 0; i < outLen; i++) {
      const center = i << 1;
      let acc = 0.0;
      if (center >= half && center + half < n) {
        for (let k = 0; k < kLen; k++) {
          acc += signal[center + k - half] * DECIM_LP_KERNEL[k];
        }
      } else {
        for (let k = 0; k < kLen; k++) {
          acc += signal[reflectIndex(center + k - half, n)] * DECIM_LP_KERNEL[k];
        }
      }
      out[i] = acc;
    }
    return out;
  }

  // 튜닝 오차 추정 (A4=440Hz 대비 반음 단위 편차, 범위 [-0.5, +0.5])
  function estimateTuning(y, sr) {
    const nFft = 4096;
    const nSamples = y.length;
    if (nSamples < nFft) {
      return 0.0;
    }
    const plan = getFFTPlan(nFft);
    const hann = buildPeriodicHann(nFft);
    const nBins = (nFft >> 1) + 1;
    const binHz = sr / nFft;
    const minBin = Math.max(2, Math.floor(150.0 / binHz));
    const maxBin = Math.min(nBins - 2, Math.ceil(2400.0 / binHz));

    const maxSampleFrames = 160;
    const step = Math.max(nFft >> 1, Math.floor((nSamples - nFft) / maxSampleFrames));

    const histBins = 100;
    const hist = new Float64Array(histBins);
    const re = new Float64Array(nFft);
    const im = new Float64Array(nFft);
    const mag = new Float64Array(nBins);

    for (let start = 0; start + nFft <= nSamples; start += step) {
      for (let i = 0; i < nFft; i++) {
        re[i] = y[start + i] * hann[i];
        im[i] = 0.0;
      }
      fftInPlace(re, im, plan);
      let frameMax = 0.0;
      for (let k = minBin - 1; k <= maxBin + 1; k++) {
        const m = Math.sqrt(re[k] * re[k] + im[k] * im[k]);
        mag[k] = m;
        if (m > frameMax) {
          frameMax = m;
        }
      }
      if (frameMax < 1e-4) {
        continue;
      }
      const peakThresh = frameMax * 0.12;
      for (let k = minBin; k <= maxBin; k++) {
        const m0 = mag[k];
        if (m0 >= peakThresh && m0 > mag[k - 1] && m0 >= mag[k + 1]) {
          // 포물선 보간으로 정밀 주파수 추정
          const alpha = Math.log(mag[k - 1] + 1e-12);
          const beta = Math.log(m0 + 1e-12);
          const gamma = Math.log(mag[k + 1] + 1e-12);
          const denom = alpha - 2.0 * beta + gamma;
          let delta = 0.0;
          if (Math.abs(denom) > 1e-12) {
            delta = 0.5 * (alpha - gamma) / denom;
            if (delta < -0.5) delta = -0.5;
            if (delta > 0.5) delta = 0.5;
          }
          const freq = (k + delta) * binHz;
          const midi = 12.0 * Math.log2(freq / 440.0) + 69.0;
          let dev = ((midi + 0.5) % 1.0);
          if (dev < 0.0) dev += 1.0;
          dev -= 0.5; // [-0.5, 0.5)
          const hIdx = Math.min(histBins - 1, Math.max(0, Math.floor((dev + 0.5) * histBins)));
          hist[hIdx] += m0;
        }
      }
    }

    // 순환 3점 평활화 후 최빈 튜닝 편차 선택
    let bestVal = 0.0;
    let bestIdx = histBins >> 1;
    for (let i = 0; i < histBins; i++) {
      const prev = hist[(i - 1 + histBins) % histBins];
      const next = hist[(i + 1) % histBins];
      const smoothed = 0.25 * prev + 0.5 * hist[i] + 0.25 * next;
      if (smoothed > bestVal) {
        bestVal = smoothed;
        bestIdx = i;
      }
    }

    if (bestVal <= 0.0) {
      return 0.0;
    }
    const tuning = ((bestIdx + 0.5) / histBins) - 0.5;
    // 극단적 오추정 방지 (일반 녹음/악기 튜닝 편차 ±0.45반음 이내)
    return Math.max(-0.45, Math.min(0.45, tuning));
  }

  // 최상위 옥타브(C7~B7)용 희소 스펙트럼 CQT 커널 생성 (모든 7개 옥타브에서 공유)
  function buildTopOctaveCqtKernels(sr, tuningSemitones) {
    const nFft = 512;
    const plan = getFFTPlan(nFft);
    // Hann 창의 메인로브 폭을 반음 간격에 맞춰 인접 반음 누설을 억제(librosa chroma_cqt 36빈/옥타브급 분리도)
    const filterScale = 1.85;
    const Q = filterScale / (Math.pow(2.0, 1.0 / 12.0) - 1.0);
    const kernels = new Array(12);
    const re = new Float64Array(nFft);
    const im = new Float64Array(nFft);

    for (let pc = 0; pc < 12; pc++) {
      const freq = C7_HZ * Math.pow(2.0, (pc + tuningSemitones) / 12.0);
      const winLen = Math.min(nFft, Math.max(16, Math.round((Q * sr) / freq)));
      const offset = (nFft - winLen) >> 1;

      re.fill(0.0);
      im.fill(0.0);

      let wSum = 0.0;
      const twoPiFOverSr = (2.0 * Math.PI * freq) / sr;
      const halfWin = (winLen - 1) * 0.5;

      for (let i = 0; i < winLen; i++) {
        const w = 0.5 * (1.0 - Math.cos((2.0 * Math.PI * i) / winLen));
        wSum += w;
        const phase = twoPiFOverSr * (i - halfWin);
        re[offset + i] = w * Math.cos(phase);
        im[offset + i] = w * Math.sin(phase);
      }

      // L1 정규화(단위 진폭 사인파에 대해 전 옥타브 동일 크기 보장)
      const invSum = 1.0 / (wSum > 0.0 ? wSum : 1.0);
      for (let i = 0; i < nFft; i++) {
        re[i] *= invSum;
        im[i] *= invSum;
      }

      fftInPlace(re, im, plan);

      // 스펙트럼 커널의 유의미한 빈만 희소 저장 (상대 임계치 0.004)
      let maxMag = 0.0;
      for (let k = 0; k < nFft; k++) {
        const m = Math.sqrt(re[k] * re[k] + im[k] * im[k]);
        if (m > maxMag) maxMag = m;
      }
      const thresh = maxMag * 0.004;
      const indices = [];
      const kRe = [];
      const kIm = [];
      // Parseval: sum(x[n]*conj(g[n])) = (1/N) * sum(X[k]*conj(G[k]))
      const invN = 1.0 / nFft;
      for (let k = 0; k < nFft; k++) {
        const m = Math.sqrt(re[k] * re[k] + im[k] * im[k]);
        if (m >= thresh) {
          indices.push(k);
          kRe.push(re[k] * invN);
          kIm.push(-im[k] * invN); // 켤레(conjugate) 사전 반영
        }
      }
      kernels[pc] = {
        indices: Uint16Array.from(indices),
        re: Float64Array.from(kRe),
        im: Float64Array.from(kIm),
      };
    }
    return { nFft: nFft, plan: plan, kernels: kernels };
  }

  // 7옥타브(C1~B7, 84빈) 정밀 옥타브 데시메이션 CQT 계산
  function computeCqt84(y, sr, hopLength, tuningSemitones, nFrames) {
    const cqt = new Float32Array(84 * nFrames);
    const { nFft, plan, kernels } = buildTopOctaveCqtKernels(sr, tuningSemitones);
    const halfFft = nFft >> 1;
    const re = new Float64Array(nFft);
    const im = new Float64Array(nFft);

    let sig = y;
    let curHop = hopLength;

    // oct = 6 (C7~B7) 부터 oct = 0 (C1~B1) 까지 내려가며 2배씩 데시메이션
    for (let oct = 6; oct >= 0; oct--) {
      const sigLen = sig.length;
      const baseBin = oct * 12;

      for (let t = 0; t < nFrames; t++) {
        const center = Math.round(t * curHop);
        const start = center - halfFft;
        for (let i = 0; i < nFft; i++) {
          const sIdx = start + i;
          if (sIdx >= 0 && sIdx < sigLen) {
            re[i] = sig[sIdx];
          } else {
            re[i] = sig[reflectIndex(sIdx, sigLen)];
          }
          im[i] = 0.0;
        }
        fftInPlace(re, im, plan);

        for (let pc = 0; pc < 12; pc++) {
          const ker = kernels[pc];
          const idxs = ker.indices;
          const kr = ker.re;
          const ki = ker.im;
          let sumRe = 0.0;
          let sumIm = 0.0;
          for (let j = 0; j < idxs.length; j++) {
            const k = idxs[j];
            const xr = re[k];
            const xi = im[k];
            sumRe += xr * kr[j] - xi * ki[j];
            sumIm += xr * ki[j] + xi * kr[j];
          }
          cqt[(baseBin + pc) * nFrames + t] = Math.sqrt(sumRe * sumRe + sumIm * sumIm);
        }
      }

      if (oct > 0) {
        sig = decimateBy2(sig);
        curHop *= 0.5;
      }
    }

    return cqt;
  }

  // 84빈 CQT에서 HPSS 화성 성분 분리 후 전체 크로마(12 x nFrames) 및 저음 크로마(12 x nFrames) 추출
  function computeHarmonicAndBassChroma(y, sr, hopLength, tuningSemitones, nFrames) {
    const cqt = computeCqt84(y, sr, hopLength, tuningSemitones, nFrames);

    // CQT 영역 HPSS (드럼/타악기 광대역 트랜지언트 제거)
    const hCqt = medianFilterRows(cqt, 84, nFrames, 17);
    const pCqt = medianFilterCols(cqt, 84, nFrames, 17);
    const cqtHarm = new Float32Array(84 * nFrames);

    for (let i = 0; i < cqt.length; i++) {
      const h2 = hCqt[i] * hCqt[i];
      const p2 = pCqt[i] * pCqt[i];
      const maskH = h2 / (h2 + p2 + 1e-12);
      cqtHarm[i] = cqt[i] * maskH;
    }

    // 1) 전체 화성 크로마 (C1~B7 7옥타브 합산 -> 프레임별 Linf 정규화 -> 9프레임 중앙값 필터)
    const rawChroma = new Float32Array(12 * nFrames);
    for (let oct = 0; oct < 7; oct++) {
      const octBase = oct * 12;
      for (let pc = 0; pc < 12; pc++) {
        const srcRow = (octBase + pc) * nFrames;
        const dstRow = pc * nFrames;
        for (let t = 0; t < nFrames; t++) {
          rawChroma[dstRow + t] += cqtHarm[srcRow + t];
        }
      }
    }

    for (let t = 0; t < nFrames; t++) {
      let colMax = 0.0;
      for (let pc = 0; pc < 12; pc++) {
        const v = rawChroma[pc * nFrames + t];
        if (v > colMax) colMax = v;
      }
      if (colMax > 1e-8) {
        const inv = 1.0 / colMax;
        for (let pc = 0; pc < 12; pc++) {
          rawChroma[pc * nFrames + t] *= inv;
        }
      }
    }
    const chroma = medianFilterRows(rawChroma, 12, nFrames, 9);

    // 2) 저음 전용 크로마 (C1~B3: 0.65*oct0 + 1.25*oct1 + 0.80*oct2 -> 9프레임 중앙값 필터)
    const rawBass = new Float32Array(12 * nFrames);
    for (let pc = 0; pc < 12; pc++) {
      const r0 = pc * nFrames;
      const r1 = (12 + pc) * nFrames;
      const r2 = (24 + pc) * nFrames;
      const dstRow = pc * nFrames;
      for (let t = 0; t < nFrames; t++) {
        rawBass[dstRow + t] =
          0.65 * cqtHarm[r0 + t] +
          1.25 * cqtHarm[r1 + t] +
          0.80 * cqtHarm[r2 + t];
      }
    }
    const bassChroma = medianFilterRows(rawBass, 12, nFrames, 9);

    return {
      chroma: chroma,
      bassChroma: bassChroma,
      nFrames: nFrames,
    };
  }

  // Ellis (2007) / librosa 방식 템포 추정 및 DP 비트 트래킹
  function beatTrack(onsetEnv, sr, hopLength, startBpm) {
    const fps = sr / hopLength;
    const nFrames = onsetEnv.length;
    const initBpm = typeof startBpm === 'number' && startBpm > 0 ? startBpm : 120.0;

    if (nFrames < 8) {
      return { tempo: initBpm, beatFrames: [] };
    }

    // 1) 어택 강도 정규화
    let sqSum = 0.0;
    let maxVal = 0.0;
    for (let i = 0; i < nFrames; i++) {
      const v = onsetEnv[i];
      sqSum += v * v;
      if (v > maxVal) maxVal = v;
    }
    if (maxVal <= 1e-8) {
      return { tempo: initBpm, beatFrames: [] };
    }
    const normFactor = Math.sqrt(sqSum / nFrames) + 1e-8;
    const normOnset = new Float64Array(nFrames);
    for (let i = 0; i < nFrames; i++) {
      normOnset[i] = onsetEnv[i] / normFactor;
    }

    // 2) 자기상관 + 로그정규 템포 사전분포로 글로벌 템포 추정 (40~220 BPM)
    const minLag = Math.max(2, Math.floor((60.0 * fps) / 220.0));
    const maxLag = Math.min(nFrames - 2, Math.ceil((60.0 * fps) / 40.0));
    if (maxLag <= minLag) {
      return { tempo: initBpm, beatFrames: [] };
    }

    const logStart = Math.log2(initBpm);
    const stdBpm = 1.0;
    let bestLag = Math.round((60.0 * fps) / initBpm);
    let bestTempoScore = -1e18;
    const acScores = new Float64Array(maxLag + 1);

    for (let lag = minLag; lag <= maxLag; lag++) {
      let acc = 0.0;
      const limit = nFrames - lag;
      for (let i = 0; i < limit; i++) {
        acc += normOnset[i] * normOnset[i + lag];
      }
      // 편향 보정 평균 자기상관
      const ac = acc / Math.max(1, limit);
      const bpm = (60.0 * fps) / lag;
      const z = (Math.log2(bpm) - logStart) / stdBpm;
      const prior = Math.exp(-0.5 * z * z);
      const score = ac * prior;
      acScores[lag] = score;
      if (score > bestTempoScore) {
        bestTempoScore = score;
        bestLag = lag;
      }
    }

    // 포물선 보간으로 소수점 템포 정밀화
    let refinedLag = bestLag;
    if (bestLag > minLag && bestLag < maxLag) {
      const yL = acScores[bestLag - 1];
      const yC = acScores[bestLag];
      const yR = acScores[bestLag + 1];
      const denom = yL - 2.0 * yC + yR;
      if (Math.abs(denom) > 1e-12) {
        let delta = 0.5 * (yL - yR) / denom;
        if (delta < -0.5) delta = -0.5;
        if (delta > 0.5) delta = 0.5;
        refinedLag = bestLag + delta;
      }
    }
    const tempo = Math.max(40.0, Math.min(220.0, (60.0 * fps) / refinedLag));
    const period = Math.max(2.0, (60.0 * fps) / tempo);

    // 3) 로컬 스코어 평활화 (Gaussian 창, sigma = period / 32)
    const sigma = Math.max(0.5, period / 32.0);
    const winR = Math.max(1, Math.round(period));
    const gauss = new Float64Array(2 * winR + 1);
    for (let k = -winR; k <= winR; k++) {
      const u = k / sigma;
      gauss[k + winR] = Math.exp(-0.5 * u * u);
    }

    const localScore = new Float64Array(nFrames);
    for (let t = 0; t < nFrames; t++) {
      let s = 0.0;
      const kMin = Math.max(-winR, -t);
      const kMax = Math.min(winR, nFrames - 1 - t);
      for (let k = kMin; k <= kMax; k++) {
        s += normOnset[t + k] * gauss[k + winR];
      }
      localScore[t] = s;
    }

    // 4) Ellis DP 누적 점수 및 역추적
    const tightness = 100.0;
    const minStep = Math.max(1, Math.round(0.5 * period));
    const maxStep = Math.max(minStep + 1, Math.round(2.0 * period));
    const logPenalty = new Float64Array(maxStep + 1);
    for (let d = minStep; d <= maxStep; d++) {
      const lr = Math.log(d / period);
      logPenalty[d] = -tightness * lr * lr;
    }

    const cumScore = new Float64Array(nFrames);
    const backlink = new Int32Array(nFrames);
    backlink.fill(-1);

    let firstBeat = true;
    for (let t = 0; t < nFrames; t++) {
      if (t < minStep) {
        cumScore[t] = localScore[t];
        backlink[t] = -1;
        continue;
      }
      let bestPrev = -1;
      let bestVal = -1e18;
      const dMax = Math.min(maxStep, t);
      for (let d = minStep; d <= dMax; d++) {
        const prev = t - d;
        const cand = cumScore[prev] + logPenalty[d];
        if (cand > bestVal) {
          bestVal = cand;
          bestPrev = prev;
        }
      }
      if (firstBeat && localScore[t] < 0.01) {
        cumScore[t] = localScore[t];
        backlink[t] = -1;
      } else {
        firstBeat = false;
        cumScore[t] = localScore[t] + bestVal;
        backlink[t] = bestPrev;
      }
    }

    // 끝 구간 최적 피크 선택
    const tailStart = Math.max(0, nFrames - Math.round(2.0 * period));
    let lastBeat = nFrames - 1;
    let bestEnd = -1e18;
    for (let t = tailStart; t < nFrames; t++) {
      if (cumScore[t] > bestEnd) {
        bestEnd = cumScore[t];
        lastBeat = t;
      }
    }

    const reversed = [];
    let cur = lastBeat;
    while (cur >= 0) {
      reversed.push(cur);
      cur = backlink[cur];
    }
    reversed.reverse();

    // 앞뒤 무음 구간의 약한 비트 트리밍
    const beatVals = reversed.map(function (idx) { return normOnset[idx]; });
    const sortedVals = beatVals.slice().sort(function (a, b) { return a - b; });
    const medBeat = sortedVals.length > 0 ? sortedVals[sortedVals.length >> 1] : 0.0;
    const trimThresh = medBeat * 0.05;

    let left = 0;
    while (left < reversed.length - 1 && normOnset[reversed[left]] < trimThresh) {
      left++;
    }
    let right = reversed.length - 1;
    while (right > left && normOnset[reversed[right]] < trimThresh) {
      right--;
    }

    return {
      tempo: tempo,
      beatFrames: reversed.slice(left, right + 1),
    };
  }

  // 통합 DSP 특징 추출 진입점 (analyzer.py와 동일한 특징 세트 반환)
  function extractAudioFeatures(y, sr, hopLength, onProgress) {
    const sampleRate = sr || DEFAULT_SR;
    const hop = hopLength || DEFAULT_HOP_LENGTH;

    if (typeof onProgress === 'function') {
      onProgress('리듬과 음량 에너지를 분석하고 있습니다...');
    }
    const stftFeat = computeStftAndOnsetFeatures(y, sampleRate, DEFAULT_N_FFT, hop);

    if (typeof onProgress === 'function') {
      onProgress('곡의 미세 튜닝과 박자를 추정하고 있습니다...');
    }
    const tuning = estimateTuning(y, sampleRate);
    const beatInit = beatTrack(stftFeat.percOnsetEnv, sampleRate, hop, 120.0);

    if (typeof onProgress === 'function') {
      onProgress('화성 크로마와 저음 근음(베이스) 특징을 추출하고 있습니다...');
    }
    const chromaFeat = computeHarmonicAndBassChroma(y, sampleRate, hop, tuning, stftFeat.nFrames);

    return {
      sr: sampleRate,
      hopLength: hop,
      nFrames: stftFeat.nFrames,
      tuning: tuning,
      tempo: beatInit.tempo,
      beatFrames: beatInit.beatFrames,
      rms: stftFeat.rms,
      onsetEnv: stftFeat.onsetEnv,
      lowOnsetEnv: stftFeat.lowOnsetEnv,
      percOnsetEnv: stftFeat.percOnsetEnv,
      percRatio: stftFeat.percRatio,
      chroma: chromaFeat.chroma,
      bassChroma: chromaFeat.bassChroma,
    };
  }

  global.ChordCaptureDSP = {
    DEFAULT_SR: DEFAULT_SR,
    DEFAULT_HOP_LENGTH: DEFAULT_HOP_LENGTH,
    DEFAULT_N_FFT: DEFAULT_N_FFT,
    getFFTPlan: getFFTPlan,
    fftInPlace: fftInPlace,
    reflectIndex: reflectIndex,
    medianFilterRows: medianFilterRows,
    medianFilterCols: medianFilterCols,
    decimateBy2: decimateBy2,
    estimateTuning: estimateTuning,
    computeStftAndOnsetFeatures: computeStftAndOnsetFeatures,
    computeCqt84: computeCqt84,
    computeHarmonicAndBassChroma: computeHarmonicAndBassChroma,
    beatTrack: beatTrack,
    extractAudioFeatures: extractAudioFeatures,
  };
})(typeof self !== 'undefined' ? self : window);
