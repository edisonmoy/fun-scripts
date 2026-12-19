(() => {
  const COLLAPSE_MS = 300;
  const SETTLE_MS = 80;
  const MAX_WAIT_FRAMES = 30;
  const CONTROL_SELECTOR = 'input.js-reviewed-checkbox, button[aria-pressed], [role="checkbox"]';
  const VIEWED_LABEL = /^viewed$/i;

  let queue = Promise.resolve();
  const inFlight = new Map(); // control -> 'queued' | 'clicked'

  const isViewedControl = (el) =>
    el.matches('input.js-reviewed-checkbox') ||
    (el.matches('button[aria-pressed], [role="checkbox"]') &&
      (VIEWED_LABEL.test(el.textContent.trim()) || VIEWED_LABEL.test((el.getAttribute('aria-label') ?? '').trim())));

  const isViewed = (control) =>
    control.checked === true ||
    control.getAttribute('aria-pressed') === 'true' ||
    control.getAttribute('aria-checked') === 'true';

  // A checkbox flips `checked` before its own click event dispatches, so read the old state from the inverse.
  const wasViewedBeforeClick = (control, event) =>
    control instanceof HTMLInputElement && event.target === control ? !control.checked : isViewed(control);

  const isShown = (el) => el.getClientRects().length > 0;

  function viewedControlFromTarget(target) {
    if (!(target instanceof Element)) return null;
    const labelControl = target.closest('label')?.control;
    if (labelControl && isViewedControl(labelControl)) return labelControl;
    const control = target.closest(CONTROL_SELECTOR);
    return control && isViewedControl(control) ? control : null;
  }

  function countViewedControls(root) {
    let count = 0;
    for (const el of root.querySelectorAll(CONTROL_SELECTOR)) {
      if (isViewedControl(el) && ++count > 1) break;
    }
    return count;
  }

  function fileContainerOf(control) {
    const classic = control.closest('.js-file');
    if (classic) return classic;
    const byId = control.closest('[id^="diff-"]');
    if (byId && countViewedControls(byId) === 1 && byId.querySelector('table')) return byId;
    const main = document.querySelector('main') ?? document.body;
    let el = control;
    while (
      !el.querySelector('table') &&
      el.parentElement &&
      el.parentElement !== main &&
      !el.parentElement.contains(main) &&
      countViewedControls(el.parentElement) === 1
    ) {
      el = el.parentElement;
    }
    return el;
  }

  function headerOf(control, container) {
    let el = control;
    while (el.parentElement && el.parentElement !== container) el = el.parentElement;
    return el;
  }

  function collapsedHeightEstimate(container, header) {
    const style = getComputedStyle(container);
    const frame = ['borderTopWidth', 'borderBottomWidth', 'paddingTop', 'paddingBottom']
      .map((prop) => parseFloat(style[prop]) || 0)
      .reduce((sum, value) => sum + value, 0);
    return header.offsetHeight + frame;
  }

  const unviewedControls = () =>
    [...document.querySelectorAll(CONTROL_SELECTOR)].filter((el) => isViewedControl(el) && !isViewed(el) && isShown(el));

  function nextUnviewedFile(current) {
    const after = unviewedControls().find(
      (el) => !current.contains(el) && current.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING,
    );
    return after ? fileContainerOf(after) : null;
  }

  function stickyTopOffset(exclude) {
    let bottom = 0;
    for (let pass = 0; pass < 5; pass++) {
      let lowest = bottom;
      for (const el of document.elementsFromPoint(window.innerWidth / 2, bottom + 1)) {
        if (exclude?.contains(el)) continue;
        const position = getComputedStyle(el).position;
        if (position !== 'sticky' && position !== 'fixed') continue;
        lowest = Math.max(lowest, el.getBoundingClientRect().bottom);
      }
      if (lowest <= bottom) break;
      bottom = lowest;
    }
    return bottom;
  }

  const scrollToY = (top) => window.scrollTo({ top, behavior: 'instant' });
  const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve));
  const easeInOutCubic = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

  function tween(durationMs, step) {
    if (durationMs <= 0) {
      step(1);
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const start = performance.now();
      const frame = (now) => {
        const progress = Math.min(1, (now - start) / durationMs);
        step(easeInOutCubic(progress));
        if (progress < 1) requestAnimationFrame(frame);
        else resolve();
      };
      requestAnimationFrame(frame);
    });
  }

  function overrideStyles(entries) {
    const saved = entries.map(([el, prop]) => [el, prop, el.style.getPropertyValue(prop), el.style.getPropertyPriority(prop)]);
    for (const [el, prop, value] of entries) el.style.setProperty(prop, value);
    return () => {
      for (const [el, prop, value, priority] of saved) {
        if (value) el.style.setProperty(prop, value, priority);
        else el.style.removeProperty(prop);
      }
    };
  }

  function naturalHeight(el) {
    const locked = el.style.height;
    el.style.height = '';
    const height = el.getBoundingClientRect().height;
    el.style.height = locked;
    return height;
  }

  async function waitForCollapse(control, container, header, expandedHeight, onFrame) {
    for (let frame = 0; frame < MAX_WAIT_FRAMES; frame++) {
      await nextFrame();
      onFrame();
      const height = naturalHeight(container);
      if (height < expandedHeight - 1) return height;
    }
    if (isViewed(control) && naturalHeight(container) >= expandedHeight - 1) {
      header.querySelector('.js-details-target[aria-expanded="true"], button[aria-expanded="true"][aria-label*="diff" i]')?.click();
    }
    await nextFrame();
    return naturalHeight(container);
  }

  function sendViewedClick(control, container) {
    if (inFlight.get(control) !== 'queued') return;
    inFlight.set(control, 'clicked');
    const live = control.isConnected
      ? control
      : container?.isConnected && [...container.querySelectorAll(CONTROL_SELECTOR)].find(isViewedControl);
    if (live) live.click();
    else console.warn('[github-smooth-viewed] The Viewed control left the page before the click was sent.');
  }

  async function collapseAndAdvance(control) {
    if (!control.isConnected || isViewed(control)) return;
    let container;
    let restoreStyles = () => {};
    try {
      const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      container = fileContainerOf(control);
      const header = headerOf(control, container);
      const body = [...container.children].filter((child) => child !== header);
      const topOffset = stickyTopOffset(container);
      let next = nextUnviewedFile(container);
      const anchor = () => {
        if (next && !next.isConnected) next = nextUnviewedFile(container);
        return next ?? container;
      };
      const keepAnchorAt = (screenTop) =>
        scrollToY(window.scrollY + anchor().getBoundingClientRect().top - screenTop);
      const startTop = anchor().getBoundingClientRect().top;
      const endTop = next ? topOffset : Math.max(startTop, topOffset);
      const fromHeight = container.getBoundingClientRect().height;
      const toHeight = Math.min(fromHeight, collapsedHeightEstimate(container, header));
      const alreadyCollapsed = fromHeight <= toHeight + 1;

      restoreStyles = overrideStyles([
        [container, 'height', `${fromHeight}px`],
        [container, 'overflow', 'clip'],
        ...body.flatMap((child) => [
          [child, 'opacity', '1'],
          [child, 'will-change', 'opacity'],
        ]),
      ]);
      await tween(reduceMotion ? 0 : COLLAPSE_MS, (eased) => {
        container.style.height = `${fromHeight + (toHeight - fromHeight) * eased}px`;
        for (const child of body) child.style.opacity = String(Math.sqrt(1 - eased));
        keepAnchorAt(startTop + (endTop - startTop) * eased);
      });

      sendViewedClick(control, container);
      keepAnchorAt(endTop);

      const finalHeight = alreadyCollapsed
        ? naturalHeight(container)
        : await waitForCollapse(control, container, header, fromHeight, () => keepAnchorAt(endTop));
      await tween(reduceMotion ? 0 : SETTLE_MS, (eased) => {
        container.style.height = `${toHeight + (finalHeight - toHeight) * eased}px`;
        keepAnchorAt(endTop);
      });
      restoreStyles();
      keepAnchorAt(endTop);
      await nextFrame();
      keepAnchorAt(endTop);
    } finally {
      sendViewedClick(control, container);
      restoreStyles();
    }
  }

  function unviewedControlAtTop() {
    const topLine = stickyTopOffset() + 1;
    return (
      unviewedControls().find((el) => {
        const rect = fileContainerOf(el).getBoundingClientRect();
        return rect.bottom > topLine && rect.top < window.innerHeight;
      }) ?? null
    );
  }

  const isTypingTarget = (el) =>
    el instanceof HTMLElement &&
    (el.isContentEditable ||
      el.matches('textarea, select, input:not([type="checkbox"], [type="radio"], [type="button"], [type="submit"])'));

  function enqueue(pickControl) {
    queue = queue
      .then(nextFrame)
      .then(async () => {
        const control = pickControl();
        if (!control) return;
        try {
          if (inFlight.get(control) === 'queued') await collapseAndAdvance(control);
        } finally {
          inFlight.delete(control);
        }
      })
      .catch((error) => console.error('[github-smooth-viewed]', error));
  }

  function sendQueuedClicks() {
    for (const [control, state] of inFlight) {
      if (state === 'queued') sendViewedClick(control);
    }
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') sendQueuedClicks();
  });
  window.addEventListener('pagehide', sendQueuedClicks);

  window.addEventListener(
    'keydown',
    (event) => {
      if (event.key !== 'v' || event.repeat || event.isComposing) return;
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (isTypingTarget(event.target)) return;
      if (!unviewedControlAtTop()) return;

      event.preventDefault();
      event.stopImmediatePropagation();
      enqueue(() => {
        const control = unviewedControlAtTop();
        if (control && !inFlight.has(control)) inFlight.set(control, 'queued');
        return control;
      });
    },
    true,
  );

  window.addEventListener(
    'click',
    (event) => {
      if (!event.isTrusted || event.button !== 0) return;
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const control = viewedControlFromTarget(event.target);
      if (!control || wasViewedBeforeClick(control, event)) return;

      event.preventDefault();
      event.stopImmediatePropagation();
      if (inFlight.has(control)) return;
      inFlight.set(control, 'queued');
      enqueue(() => control);
    },
    true,
  );
})();
