(function () {
  'use strict';

  importScripts('./dsp.js', './chord_engine.js');

  self.onmessage = function (ev) {
    const data = ev.data || {};
    try {
      const engine = self.ChordCaptureChordEngine;
      if (!engine || typeof engine.analyzePcm !== 'function') {
        throw new Error('코드 분석 엔진 초기화에 실패했습니다.');
      }
      const result = engine.analyzePcm(data.pcm, data.sampleRate, {
        fileName: data.fileName,
        timeSignature: data.timeSignature,
        onProgress: function (message) {
          self.postMessage({ type: 'progress', message: message });
        },
      });
      self.postMessage({ type: 'result', result: result });
    } catch (err) {
      self.postMessage({
        type: 'error',
        message: (err && err.message) ? err.message : '코드 진행을 분석하는 중 오류가 발생했습니다.',
      });
    }
  };
})();
