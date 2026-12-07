function read(key, fallback = '') {
  try {
    return sessionStorage.getItem(key) ?? fallback;
  } catch (_) {
    return fallback;
  }
}

function write(key, value) {
  try {
    if (value === null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, String(value));
  } catch (_) {
    // Login still works in memory when storage is blocked.
  }
}

module.exports = { read, write };
