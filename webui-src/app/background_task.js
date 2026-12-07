function startBackgroundTask(task, interval, inScope) {
  let stopped = false;
  let timer;
  const run = async () => {
    if (stopped || !inScope()) return;
    try {
      await task();
    } catch (error) {
      console.error('[RS] Background task failed:', error);
    }
    if (!stopped && inScope()) timer = setTimeout(run, interval);
  };
  run();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

module.exports = startBackgroundTask;
