/* global module, setImmediate, structuredClone */

// A small in-memory IndexedDB with the calls that the disk library uses. One instance is
// the storage of one browser: a new library on the same instance is a page reload.
// `hold()` stops the next open until the returned function is called; `failOpen` and
// `failRead` make the load fail.

function createFakeIndexedDB() {
  const stores = new Map(); // store name -> Map(key -> record)
  const keyPaths = new Map();
  let gate = Promise.resolve();

  function later(fn) {
    gate.then(function () { setImmediate(fn); });
  }

  function makeTransaction(readOnly) {
    const tx = { oncomplete: null, onabort: null, onerror: null, error: null };
    function request(work) {
      const result = { onsuccess: null, onerror: null, result: undefined, error: null };
      setImmediate(function () {
        if (readOnly && factory.failRead) {
          result.error = new Error("simulated read error");
          if (result.onerror) result.onerror({ target: result });
          return;
        }
        result.result = work();
        if (result.onsuccess) result.onsuccess({ target: result });
      });
      return result;
    }
    tx.objectStore = function (name) {
      const data = stores.get(name);
      const keyPath = keyPaths.get(name);
      return {
        getAll: function () { return request(function () { return Array.from(data.values()).map(function (value) { return structuredClone(value); }); }); },
        get: function (key) { return request(function () { return data.has(key) ? structuredClone(data.get(key)) : undefined; }); },
        put: function (value) {
          const copy = structuredClone(value);
          return request(function () { data.set(copy[keyPath], copy); });
        },
        delete: function (key) { return request(function () { data.delete(key); }); },
      };
    };
    // Runs after the requests of the transaction.
    setImmediate(function () {
      setImmediate(function () { if (tx.oncomplete) tx.oncomplete(); });
    });
    return tx;
  }

  const database = {
    objectStoreNames: { contains: function (name) { return stores.has(name); } },
    createObjectStore: function (name, options) {
      stores.set(name, new Map());
      keyPaths.set(name, options.keyPath);
    },
    transaction: function (names, mode) { return makeTransaction(mode === "readonly"); },
  };

  const factory = {
    failOpen: false,
    failRead: false,
    stores: stores,
    hold: function () {
      let release;
      gate = new Promise(function (resolve) { release = resolve; });
      return release;
    },
    open: function () {
      const request = { onsuccess: null, onerror: null, onupgradeneeded: null, error: null };
      later(function () {
        if (factory.failOpen) {
          request.error = new Error("simulated open error");
          if (request.onerror) request.onerror({ target: request });
          return;
        }
        if (request.onupgradeneeded) request.onupgradeneeded({ target: { result: database } });
        if (request.onsuccess) request.onsuccess({ target: { result: database } });
      });
      return request;
    },
  };
  return factory;
}

module.exports = { createFakeIndexedDB };
