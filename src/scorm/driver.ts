/**
 * Micro-driver JavaScript ligero para comunicación con la API SCORM 1.2 de Brightspace
 * (`window.parent.API` / `window.opener.API`).
 * Implementa el ciclo de vida: LMSInitialize -> LMSGetValue/LMSSetValue -> LMSCommit -> LMSFinish.
 */
export const SCORM_12_DRIVER_JS = `(function (global) {
  function findApi(win) {
    var attempts = 0;
    while (win && !win.API && win.parent && win.parent !== win && attempts < 10) {
      attempts += 1;
      win = win.parent;
    }
    return win && win.API ? win.API : null;
  }

  function getApi() {
    return findApi(global) || (global.opener ? findApi(global.opener) : null);
  }

  var api = null;
  var initialized = false;

  global.ScormDriver = {
    init: function () {
      api = getApi();
      if (!api) return false;
      initialized = api.LMSInitialize("") === "true";
      return initialized;
    },
    getValue: function (element) {
      if (!api) return "";
      return api.LMSGetValue(element);
    },
    setValue: function (element, value) {
      if (!api) return false;
      return api.LMSSetValue(element, String(value)) === "true";
    },
    setStatus: function (status) {
      return this.setValue("cmi.core.lesson_status", status);
    },
    setBookmark: function (location) {
      return this.setValue("cmi.core.lesson_location", location);
    },
    getBookmark: function () {
      return this.getValue("cmi.core.lesson_location");
    },
    setScore: function (raw, min, max) {
      if (min !== undefined) this.setValue("cmi.core.score.min", min);
      if (max !== undefined) this.setValue("cmi.core.score.max", max);
      return this.setValue("cmi.core.score.raw", raw);
    },
    commit: function () {
      if (!api) return false;
      return api.LMSCommit("") === "true";
    },
    finish: function () {
      if (!api || !initialized) return false;
      this.commit();
      initialized = false;
      return api.LMSFinish("") === "true";
    }
  };
})(window);
`;
