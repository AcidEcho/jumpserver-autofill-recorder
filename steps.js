// 面板和后台共用步骤约束，避免本地预览与实际保存的顺序不一致。
globalThis.JmsSteps = (() => {
  function canMove(steps, index, direction) {
    const neighbor = index + (direction === 'up' ? -1 : 1);
    return index >= 0 && index < steps.length && neighbor >= 0 && neighbor < steps.length
      && steps[index].command !== 'select_frame' && steps[neighbor].command !== 'select_frame';
  }

  function canDelete(steps, index) {
    if (!steps[index]) return false;
    if (steps[index].command !== 'select_frame') return true;
    // 后续还有依赖当前 frame 的操作时，删除切换步骤会把操作移到另一个文档。
    for (const step of steps.slice(index + 1)) {
      if (step.command === 'select_frame' && step.target === 'index=-1') return true;
      if (step.command !== 'sleep') return false;
    }
    return true;
  }

  const limits = { common: [1, 30], v4: [1, 60], v5: [0, 30] };

  function secondsRange(version) {
    return limits[version].join('–');
  }

  function validSeconds(value, version = 'common') {
    const [min, max] = limits[version];
    return /^(0|[1-9]\d?)$/.test(String(value)) && Number(value) >= min && Number(value) <= max;
  }

  return { canMove, canDelete, validSeconds, secondsRange };
})();
