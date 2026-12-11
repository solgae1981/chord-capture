(function () {
  'use strict';

  const MAX_FILE_SIZE_MB = 100;
  const MAX_FILE_SIZE_BYTES = MAX_FILE_SIZE_MB * 1024 * 1024;
  const KNOWN_MEDIA_EXTS = new Set([
    '.mp3', '.wav', '.m4a', '.flac', '.ogg', '.aac', '.wma',
    '.aiff', '.aif', '.opus', '.mp4', '.mov', '.mkv', '.webm',
    '.avi', '.m4v', '.wmv', '.flv', '.mpeg', '.mpg', '.3gp', '.ts',
  ]);
  const FORBIDDEN_FILENAME_CHARS_RE = /[\\/:*?"<>|\r\n\t\x00-\x1f]/g;

  // DOM 요소
  const mainView = document.getElementById('main-view');
  const guideView = document.getElementById('guide-view');
  const appsView = document.getElementById('apps-view');
  const solgaeAppsContainer = document.getElementById('solgae-apps-container');
  const appFooter = document.querySelector('.app-footer');
  const guideHeading = document.getElementById('guide-heading');
  const btnOpenGuide = document.getElementById('btn-open-guide');
  const btnSolgaeApps = document.getElementById('btn-solgae-apps');
  const btnCloseGuide = document.getElementById('btn-close-guide');

  const fileInput = document.getElementById('audio-file-input');
  const btnAttachFile = document.getElementById('btn-attach-file');
  const btnClearFile = document.getElementById('btn-clear-file');
  const selectedFileInfoEl = document.getElementById('selected-file-info');
  const timeSignatureSelect = document.getElementById('time-signature-select');
  const btnAnalyze = document.getElementById('btn-analyze');
  const statusMessageEl = document.getElementById('status-message');

  const resultSection = document.getElementById('result-section');
  const resultHeading = document.getElementById('result-heading');
  const resultSummaryEl = document.getElementById('result-summary');
  const keySelect = document.getElementById('key-select');
  const btnPreviewTranspose = document.getElementById('btn-preview-transpose');
  const btnSaveTxt = document.getElementById('btn-save-txt');
  const btnCopyResult = document.getElementById('btn-copy-result');
  const resultPreviewEl = document.getElementById('result-preview');

  const btnCopyEmail = document.getElementById('btn-copy-email');
  const copyEmailStatusEl = document.getElementById('copy-email-status');

  // 상태 변수
  let selectedFile = null;
  let isAnalyzing = false;
  let currentAnalysis = null;
  let currentRendered = null;
  let statusTimerId = null;
  let copyStatusTimer = null;
  let copyRevealTimer = null;

  function setStatus(message, tone) {
    if (!statusMessageEl) {
      return;
    }
    if (statusTimerId !== null) {
      window.clearTimeout(statusTimerId);
      statusTimerId = null;
    }
    statusMessageEl.classList.remove('is-success', 'is-error');
    if (tone === 'success') {
      statusMessageEl.classList.add('is-success');
    } else if (tone === 'error') {
      statusMessageEl.classList.add('is-error');
    }
    statusMessageEl.textContent = '';
    statusTimerId = window.setTimeout(function () {
      statusTimerId = null;
      statusMessageEl.textContent = message;
    }, 16);
  }

  function focusElementSafely(el) {
    if (!el || typeof el.focus !== 'function') {
      return;
    }
    window.requestAnimationFrame(function () {
      window.setTimeout(function () {
        el.focus({ preventScroll: false });
      }, 60);
    });
  }

  function formatFileSize(bytes) {
    const mb = bytes / (1024 * 1024);
    if (mb >= 1) {
      return mb.toFixed(1) + 'MB';
    }
    const kb = Math.max(1, Math.round(bytes / 1024));
    return kb + 'KB';
  }

  function getDisplayStem(fileName) {
    const normalized = String(fileName || '').normalize('NFC').trim();
    const lastDot = normalized.lastIndexOf('.');
    if (lastDot > 0) {
      const ext = normalized.slice(lastDot).toLowerCase();
      if (KNOWN_MEDIA_EXTS.has(ext)) {
        return normalized.slice(0, lastDot).trim() || '분석결과';
      }
    }
    return normalized || '분석결과';
  }

  function sanitizeSaveFileName(baseName, koreanKeyName) {
    const cleanBase = String(baseName || '분석결과')
      .normalize('NFC')
      .replace(FORBIDDEN_FILENAME_CHARS_RE, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^[.\s]+|[.\s]+$/g, '') || '분석결과';
    const cleanKey = String(koreanKeyName || '')
      .normalize('NFC')
      .replace(FORBIDDEN_FILENAME_CHARS_RE, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return cleanKey ? (cleanBase + '_' + cleanKey + '.txt') : (cleanBase + '.txt');
  }

  function resetResultView() {
    currentAnalysis = null;
    currentRendered = null;
    if (resultSection) {
      resultSection.hidden = true;
    }
    if (resultSummaryEl) {
      resultSummaryEl.textContent = '';
    }
    if (keySelect) {
      keySelect.innerHTML = '';
    }
    if (resultPreviewEl) {
      resultPreviewEl.value = '';
    }
  }

  function setBusyState(busy) {
    isAnalyzing = busy;
    if (btnAttachFile) {
      btnAttachFile.disabled = busy;
    }
    if (btnClearFile) {
      btnClearFile.disabled = busy;
    }
    if (timeSignatureSelect) {
      timeSignatureSelect.disabled = busy;
    }
    if (btnOpenGuide) {
      btnOpenGuide.disabled = busy;
    }
    if (btnAnalyze) {
      btnAnalyze.disabled = busy;
      btnAnalyze.classList.toggle('is-loading', busy);
      btnAnalyze.textContent = busy ? '코드 진행을 분석하고 있습니다...' : '코드 진행 분석하기';
    }
  }

  const SOLGAE_APPS_SCRIPT_URL = 'https://solgae1981.github.io/solgae-apps/showcase.js?v=1.3.0';
  let solgaeAppsScriptPromise = null;
  let appsReturnView = 'main';

  function loadSolgaeAppsScript() {
    if (window.SolgaeApps && typeof window.SolgaeApps.render === 'function') {
      return Promise.resolve(window.SolgaeApps);
    }
    if (solgaeAppsScriptPromise) {
      return solgaeAppsScriptPromise;
    }
    solgaeAppsScriptPromise = new Promise(function (resolve, reject) {
      const script = document.createElement('script');
      script.src = SOLGAE_APPS_SCRIPT_URL;
      script.async = true;
      script.onload = function () {
        if (window.SolgaeApps && typeof window.SolgaeApps.render === 'function') {
          resolve(window.SolgaeApps);
        } else {
          solgaeAppsScriptPromise = null;
          reject(new Error('SolgaeApps renderer missing'));
        }
      };
      script.onerror = function () {
        solgaeAppsScriptPromise = null;
        reject(new Error('Failed to load showcase.js'));
      };
      document.head.appendChild(script);
    });
    return solgaeAppsScriptPromise;
  }

  function updateAppsHash(showApps) {
    const nextHash = showApps ? '#apps' : '';
    const curHash = window.location.hash || '';
    if (curHash === nextHash) {
      return;
    }
    try {
      if (nextHash) {
        history.pushState(null, '', nextHash);
      } else {
        history.pushState(null, '', window.location.pathname + window.location.search);
      }
    } catch (_err) {
      if (nextHash) {
        window.location.hash = nextHash;
      }
    }
  }

  function openAppsView(options) {
    if (!appsView || !solgaeAppsContainer) {
      return;
    }
    const opts = options || {};
    const fromGuide = Boolean(opts.fromGuide);
    const updateHash = opts.updateHash !== false;
    const moveFocus = opts.moveFocus !== false;

    appsReturnView = fromGuide ? 'guide' : 'main';
    if (mainView) mainView.hidden = true;
    if (guideView) guideView.hidden = true;
    appsView.hidden = false;
    if (appFooter) appFooter.hidden = true;
    window.scrollTo({ top: 0, behavior: 'auto' });
    if (updateHash) {
      updateAppsHash(true);
    }

    loadSolgaeAppsScript()
      .then(function (api) {
        return api.render(solgaeAppsContainer, {
          appId: 'chord-capture',
          closeLabel: '닫기',
          onClose: function () {
            closeAppsView({ updateHash: true });
          },
        });
      })
      .then(function (headingEl) {
        if (moveFocus && headingEl) {
          focusElementSafely(headingEl);
        }
      })
      .catch(function () {
        solgaeAppsContainer.innerHTML = '';
        const h2 = document.createElement('h2');
        h2.className = 'block-heading';
        h2.tabIndex = -1;
        h2.textContent = "'솔개의 공방' 소개 페이지";
        const p = document.createElement('p');
        p.className = 'guide-text';
        p.textContent = '프로그램 목록을 불러오지 못했습니다. 인터넷 연결 상태를 확인한 뒤 다시 시도해 주세요.';
        const closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.className = 'action-btn action-btn--primary';
        closeBtn.textContent = '닫기';
        closeBtn.addEventListener('click', function () {
          closeAppsView({ updateHash: true });
        });
        solgaeAppsContainer.appendChild(h2);
        solgaeAppsContainer.appendChild(p);
        solgaeAppsContainer.appendChild(closeBtn);
        if (moveFocus) {
          focusElementSafely(h2);
        }
      });
  }

  function closeAppsView(options) {
    if (!appsView) {
      return;
    }
    const opts = options || {};
    const updateHash = opts.updateHash !== false;
    appsView.hidden = true;
    if (appFooter) appFooter.hidden = false;
    if (updateHash) {
      updateAppsHash(false);
    }
    if (appsReturnView === 'guide' && guideView) {
      if (mainView) mainView.hidden = true;
      guideView.hidden = false;
      window.scrollTo({ top: 0, behavior: 'auto' });
      focusElementSafely(btnSolgaeApps || guideHeading);
    } else {
      if (guideView) guideView.hidden = true;
      if (mainView) mainView.hidden = false;
      window.scrollTo({ top: 0, behavior: 'auto' });
      focusElementSafely(btnOpenGuide);
    }
  }

  // 사용방법 및 앱 소개 화면 전환
  function openGuide() {
    if (!mainView || !guideView) {
      return;
    }
    if (appsView) appsView.hidden = true;
    if (appFooter) appFooter.hidden = false;
    mainView.hidden = true;
    guideView.hidden = false;
    window.scrollTo({ top: 0, behavior: 'auto' });
    focusElementSafely(guideHeading);
  }

  function closeGuide() {
    if (!mainView || !guideView) {
      return;
    }
    if (appsView) appsView.hidden = true;
    if (appFooter) appFooter.hidden = false;
    guideView.hidden = true;
    mainView.hidden = false;
    window.scrollTo({ top: 0, behavior: 'auto' });
    focusElementSafely(btnOpenGuide);
  }

  // 파일 첨부 검증 및 표시
  function handleFileSelection(file) {
    if (!file) {
      return;
    }

    if (file.size <= 0) {
      selectedFile = null;
      if (fileInput) {
        fileInput.value = '';
      }
      resetResultView();
      updateFileDisplay();
      setStatus('파일 내용이 비어 있습니다. 올바른 음악 또는 동영상 파일을 첨부해 주세요.', 'error');
      return;
    }

    if (file.size > MAX_FILE_SIZE_BYTES) {
      const sizeMb = (file.size / (1024 * 1024)).toFixed(1);
      selectedFile = null;
      if (fileInput) {
        fileInput.value = '';
      }
      resetResultView();
      updateFileDisplay();
      setStatus(
        '파일 용량이 제한(' + MAX_FILE_SIZE_MB + 'MB)을 초과했습니다. (현재: ' +
          sizeMb + 'MB) ' + MAX_FILE_SIZE_MB + 'MB 이하의 음악 또는 동영상 파일을 첨부해 주세요.',
        'error'
      );
      return;
    }

    selectedFile = file;
    resetResultView();
    updateFileDisplay();
    setStatus(
      '파일이 첨부되었습니다. 박자 설정을 확인한 뒤 코드 진행 분석하기를 눌러 주세요.',
      'success'
    );
  }

  function updateFileDisplay() {
    if (!selectedFileInfoEl || !btnClearFile) {
      return;
    }
    if (selectedFile) {
      selectedFileInfoEl.textContent =
        '선택된 파일: ' + selectedFile.name.normalize('NFC') + ' (' + formatFileSize(selectedFile.size) + ')';
      selectedFileInfoEl.classList.add('has-file');
      btnClearFile.hidden = false;
    } else {
      selectedFileInfoEl.textContent = '첨부된 파일이 없습니다.';
      selectedFileInfoEl.classList.remove('has-file');
      btnClearFile.hidden = true;
    }
  }

  function clearSelectedFile() {
    selectedFile = null;
    if (fileInput) {
      fileInput.value = '';
    }
    resetResultView();
    updateFileDisplay();
    setStatus('첨부된 파일을 해제했습니다. 새 음악 또는 동영상 파일을 첨부해 주세요.', '');
    focusElementSafely(btnAttachFile);
  }

  // 분석 결과 표시 (2~3단계 엔진 연동용)
  function renderAnalysisResult(analysis) {
    currentAnalysis = analysis;
    currentRendered = {
      text: analysis.text,
      key: analysis.key,
      key_korean: analysis.key_korean,
      original_key: analysis.original_key,
      is_transposed: false,
      target_root: analysis.orig_root,
    };

    if (keySelect) {
      keySelect.innerHTML = '';
      (analysis.key_options || []).forEach(function (opt) {
        const optionEl = document.createElement('option');
        optionEl.value = opt.value;
        optionEl.textContent = opt.label;
        keySelect.appendChild(optionEl);
      });
    }

    updateResultSummary();

    if (resultPreviewEl) {
      resultPreviewEl.value = currentRendered.text;
    }
    if (resultSection) {
      resultSection.hidden = false;
    }
  }

  function updateResultSummary() {
    if (!resultSummaryEl || !currentAnalysis || !currentRendered) {
      return;
    }
    const keyPart = currentRendered.is_transposed
      ? '조성: ' + currentRendered.key + ' (원본: ' + currentRendered.original_key + ')'
      : '조성: ' + currentRendered.key;
    resultSummaryEl.textContent =
      keyPart +
      ' · 박자: ' + currentAnalysis.time_signature +
      ' · 진행형식: ' + currentAnalysis.progression_form +
      ' · 총 ' + currentAnalysis.total_bars + '마디';
  }

  async function handleAnalyzeClick() {
    if (isAnalyzing) {
      return;
    }
    if (!selectedFile) {
      setStatus('먼저 음악 또는 동영상 파일을 첨부해 주세요.', 'error');
      focusElementSafely(btnAttachFile);
      return;
    }

    const engine = window.ChordCaptureEngine;
    if (!engine || typeof engine.analyzeFile !== 'function') {
      setStatus(
        '현재 1단계 화면 및 파일 검증 구성이 완료된 상태입니다. 2~3단계 코드 분석 엔진이 연결되면 이 버튼으로 바로 분석할 수 있습니다.',
        ''
      );
      return;
    }

    resetResultView();
    setBusyState(true);
    setStatus('오디오 데이터를 읽고 코드 진행을 분석하고 있습니다. 잠시만 기다려 주세요.', '');

    try {
      const tsValue = timeSignatureSelect ? timeSignatureSelect.value : 'auto';
      const result = await engine.analyzeFile(selectedFile, {
        timeSignature: tsValue,
        onProgress: function (progressMsg) {
          if (progressMsg) {
            setStatus(progressMsg, '');
          }
        },
      });
      renderAnalysisResult(result);
      setStatus(
        '코드 진행 분석이 완료되었습니다. 조성: ' + result.key +
          ', 박자: ' + result.time_signature +
          ', 총 ' + result.total_bars + '마디입니다.',
        'success'
      );
      focusElementSafely(resultHeading);
    } catch (err) {
      const msg = (err && err.message) ? err.message : '코드 진행을 분석하는 중 오류가 발생했습니다.';
      setStatus(msg, 'error');
    } finally {
      setBusyState(false);
    }
  }

  function syncRenderedWithSelectedKey() {
    const engine = window.ChordCaptureEngine;
    if (!currentAnalysis || !currentAnalysis.score_data || !engine || typeof engine.renderScoreText !== 'function') {
      return false;
    }
    const targetVal = keySelect ? keySelect.value : 'original';
    const rendered = engine.renderScoreText(currentAnalysis.score_data, targetVal);
    currentRendered = rendered;
    updateResultSummary();
    if (resultPreviewEl) {
      resultPreviewEl.value = rendered.text;
    }
    return true;
  }

  function handlePreviewTranspose() {
    if (!syncRenderedWithSelectedKey() || !currentRendered) {
      return;
    }
    if (currentRendered.is_transposed) {
      setStatus(
        currentRendered.key + ' 조성으로 이조된 코드 진행 미리보기를 표시했습니다. 저장하기를 눌러 텍스트 파일로 저장할 수 있습니다.',
        'success'
      );
    } else {
      setStatus('원본 조성(' + currentRendered.key + ') 코드 진행 미리보기를 표시했습니다.', 'success');
    }
  }

  function handleSaveTxt() {
    if (!currentAnalysis) {
      return;
    }
    syncRenderedWithSelectedKey();
    if (!currentRendered || !currentRendered.text) {
      return;
    }
    const baseName = (currentAnalysis.score_data && currentAnalysis.score_data.display_name)
      || (selectedFile ? getDisplayStem(selectedFile.name) : '분석결과');
    const fileName = sanitizeSaveFileName(baseName, currentRendered.key_korean);
    const blob = new Blob([currentRendered.text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = fileName;
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    window.setTimeout(function () {
      URL.revokeObjectURL(url);
    }, 1000);
    setStatus(fileName + ' 파일 저장을 시작했습니다.', 'success');
  }

  function copyTextFallback(text) {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.setAttribute('aria-hidden', 'true');
    textarea.style.position = 'fixed';
    textarea.style.top = '-9999px';
    textarea.style.left = '-9999px';
    textarea.style.fontSize = '16px';
    document.body.appendChild(textarea);
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch (e) {
      ok = false;
    }
    document.body.removeChild(textarea);
    return ok;
  }

  function copyToClipboard(text, onSuccess, onFail) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      navigator.clipboard.writeText(text).then(onSuccess).catch(function () {
        if (copyTextFallback(text)) {
          onSuccess();
        } else {
          onFail();
        }
      });
    } else if (copyTextFallback(text)) {
      onSuccess();
    } else {
      onFail();
    }
  }

  function handleCopyResult() {
    if (!currentRendered || !currentRendered.text) {
      return;
    }
    copyToClipboard(
      currentRendered.text,
      function () {
        setStatus('현재 표시된 코드 진행 텍스트가 클립보드에 복사되었습니다.', 'success');
      },
      function () {
        setStatus('자동 복사에 실패했습니다. 미리보기 영역에서 직접 선택해 복사해 주세요.', 'error');
      }
    );
  }

  // 무단 수집 방지 문의 메일 주소 동적 조합
  function buildContactAddress() {
    const localPart = [112, 108, 117, 115, 107, 121, 109];
    const sep = [64];
    const domainPart = [110, 97, 118, 101, 114, 46, 99, 111, 109];
    return String.fromCharCode.apply(null, localPart.concat(sep, domainPart));
  }

  function showCopyEmailStatus(message) {
    if (!copyEmailStatusEl) {
      return;
    }
    if (copyStatusTimer !== null) {
      window.clearTimeout(copyStatusTimer);
      copyStatusTimer = null;
    }
    if (copyRevealTimer !== null) {
      window.clearTimeout(copyRevealTimer);
      copyRevealTimer = null;
    }
    copyEmailStatusEl.hidden = false;
    copyEmailStatusEl.textContent = '';
    copyRevealTimer = window.setTimeout(function () {
      copyRevealTimer = null;
      copyEmailStatusEl.textContent = message;
    }, 16);
    copyStatusTimer = window.setTimeout(function () {
      copyStatusTimer = null;
      copyEmailStatusEl.textContent = '';
      copyEmailStatusEl.hidden = true;
    }, 4500);
  }

  // 이벤트 바인딩
  if (btnOpenGuide) {
    btnOpenGuide.addEventListener('click', openGuide);
  }
  if (btnSolgaeApps) {
    btnSolgaeApps.addEventListener('click', function () {
      openAppsView({ fromGuide: true, updateHash: true, moveFocus: true });
    });
  }
  if (btnCloseGuide) {
    btnCloseGuide.addEventListener('click', closeGuide);
  }

  if (btnAttachFile && fileInput) {
    btnAttachFile.addEventListener('click', function () {
      if (!isAnalyzing) {
        fileInput.click();
      }
    });
    fileInput.addEventListener('change', function () {
      if (fileInput.files && fileInput.files.length > 0) {
        handleFileSelection(fileInput.files[0]);
      }
    });
  }

  if (btnClearFile) {
    btnClearFile.addEventListener('click', clearSelectedFile);
  }

  if (btnAnalyze) {
    btnAnalyze.addEventListener('click', handleAnalyzeClick);
  }

  if (btnPreviewTranspose) {
    btnPreviewTranspose.addEventListener('click', handlePreviewTranspose);
  }

  if (btnSaveTxt) {
    btnSaveTxt.addEventListener('click', handleSaveTxt);
  }

  if (btnCopyResult) {
    btnCopyResult.addEventListener('click', handleCopyResult);
  }

  if (btnCopyEmail) {
    btnCopyEmail.addEventListener('click', function () {
      const address = buildContactAddress();
      copyToClipboard(
        address,
        function () {
          showCopyEmailStatus('메일 주소가 클립보드에 복사되었습니다.');
        },
        function () {
          showCopyEmailStatus('자동 복사에 실패했습니다. 브라우저 권한을 확인해 주세요.');
        }
      );
    });
  }

  // 시각용 라벨 클릭 시 해당 컨트롤로 포커스 위임 (보이스오버 중복 낭독 방지 유지)
  document.querySelectorAll('[data-focus-target]').forEach(function (labelEl) {
    labelEl.addEventListener('click', function () {
      const targetId = labelEl.getAttribute('data-focus-target');
      const target = targetId ? document.getElementById(targetId) : null;
      if (target && !target.disabled) {
        target.focus();
      }
    });
  });

  // Esc 키로 사용방법 및 앱 소개 / 솔개의 공방 프로그램들 닫기
  document.addEventListener('keydown', function (ev) {
    if (appsView && !appsView.hidden && ev.key === 'Escape') {
      ev.preventDefault();
      closeAppsView({ updateHash: true });
      return;
    }
    if (guideView && !guideView.hidden && ev.key === 'Escape') {
      ev.preventDefault();
      closeGuide();
    }
  });

  function syncAppsRouteFromHash(moveFocus) {
    const isAppsHash = (window.location.hash || '').trim().toLowerCase() === '#apps';
    if (isAppsHash) {
      if (appsView && appsView.hidden) {
        openAppsView({ fromGuide: false, updateHash: false, moveFocus: moveFocus });
      }
    } else if (appsView && !appsView.hidden) {
      closeAppsView({ updateHash: false });
    }
  }

  window.addEventListener('hashchange', function () {
    syncAppsRouteFromHash(true);
  });
  window.addEventListener('popstate', function () {
    syncAppsRouteFromHash(true);
  });
  syncAppsRouteFromHash(false);

  // PWA 오프라인 서비스 워커 등록 (http/https 환경 전용)
  if (
    'serviceWorker' in navigator &&
    window.location &&
    (window.location.protocol === 'https:' || window.location.protocol === 'http:')
  ) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('./sw.js').catch(function () {
        // 서비스 워커 미지원/차단 환경에서는 일반 웹앱으로 정상 동작
      });
    });
  }
})();
