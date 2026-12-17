import { envReady } from "/js/config/config.js";
import { APP_CONFIG } from "/js/config/app.config.js";
import { initDatabaseClient } from "/js/core/db.js";
import { RealtimeManager } from "/js/core/realtime.js";
import {
  PenataranService,
  PENATARAN_SCHEMA_VERSION,
  LIBAT_URUS_MAX_SCORE,
  PPPDM_PENYERTAAN_MAX_SCORE,
  PPPDM_PENCAPAIAN_MAX_SCORE,
  TARGET_GURU_CERTIFICATES,
  calculatePppdmPenyertaanScore,
  calculatePppdmPencapaianScore,
  getCurrentPenataranYear
} from "/js/services/penataran.service.js";
import { toggleLoading } from "/js/core/helpers.js";
import { createScrollPager } from "/js/core/scroll-pager.js";

let lastKnownCurrentYear = getCurrentPenataranYear();
let masterPenataranList = [];
let filteredPenataranList = [];
let activePenataranFilter = "ALL";
let activeDaerahPenataran = "ALL";
let activeTahunPenataran = lastKnownCurrentYear;
let availableTahunPenataran = [lastKnownCurrentYear];
let purataSemasa = 0;
let realtimeSubscribed = false;
let deleteBusy = false;
let detailSpiderChart = null;
let libatUrusMapsByYear = {};
let pppdmMapsByYear = {};

function clearElement(el) {
  if (!el) {
    return;
  }
  while (el.firstChild) {
    el.removeChild(el.firstChild);
  }
}

function createIcon(iconClass) {
  const icon = document.createElement("i");
  icon.className = iconClass;
  return icon;
}

function showAlert(options) {
  if (typeof window !== "undefined" && window.Swal && typeof window.Swal.fire === "function") {
    return window.Swal.fire(options);
  }
  const message =
    options && (options.text || options.title)
      ? `${options.title || ""}\n${options.text || ""}`.trim()
      : "";
  if (options && options.showCancelButton) {
    const confirmed = window.confirm(message);
    return Promise.resolve({ isConfirmed: confirmed });
  }
  if (message) {
    window.alert(message);
  }
  return Promise.resolve({ isConfirmed: true });
}

function renderTbodyStatus(tbody, iconClass, text, rowClass) {
  if (!tbody) {
    return;
  }
  if (
    tbody.__scrollPagerInstance &&
    typeof tbody.__scrollPagerInstance.destroy === "function"
  ) {
    tbody.__scrollPagerInstance.destroy();
  }
  clearElement(tbody);
  const tr = document.createElement("tr");
  const td = document.createElement("td");
  td.colSpan = 7;
  td.className = rowClass;
  if (iconClass) {
    td.appendChild(createIcon(iconClass));
  }
  td.appendChild(document.createTextNode(text));
  tr.appendChild(td);
  tbody.appendChild(tr);
}

function formatPenarafanFromPercent(percentValue) {
  const pct = Number(percentValue) || 0;
  if (pct >= 90) {
    return "5 Bintang (Cemerlang)";
  }
  if (pct >= 80) {
    return "4 Bintang (Baik)";
  }
  if (pct >= 60) {
    return "3 Bintang (Harapan)";
  }
  if (pct >= 40) {
    return "2 Bintang (Sederhana)";
  }
  return "1 Bintang (Lemah)";
}

function resolveLibatUrusInfo(item) {
  const safeItem = item && typeof item === "object" ? item : {};
  const yr = Number(safeItem.tahun) || getCurrentPenataranYear();
  const targetYear = yr - 1;
  const kod = String(safeItem.kod_sekolah || "").trim().toUpperCase();
  const dimensi =
    safeItem.skor_dimensi && typeof safeItem.skor_dimensi === "object"
      ? safeItem.skor_dimensi
      : {};
  const saved =
    dimensi.libat_urus_delima && typeof dimensi.libat_urus_delima === "object"
      ? dimensi.libat_urus_delima
      : null;

  const yearMap = libatUrusMapsByYear[yr];
  if (yearMap && typeof yearMap === "object") {
    const live = yearMap[kod];
    const hasReport = Boolean(live && live.hasReport);
    const count = hasReport ? Math.max(1, parseInt(live.count, 10) || 1) : 0;
    return {
      kod_sekolah: kod,
      assessmentYear: yr,
      targetYear,
      hasReport,
      count,
      statusLabel: hasReport ? "ADA" : "TIADA",
      score: hasReport ? LIBAT_URUS_MAX_SCORE : 0
    };
  }

  if (saved) {
    const count = Math.max(0, parseInt(saved.count, 10) || 0);
    const hasReport =
      Boolean(saved.hasReport) || count > 0 || Number(saved.score) > 0;
    return {
      kod_sekolah: kod,
      assessmentYear: yr,
      targetYear: Number(saved.targetYear) || targetYear,
      hasReport,
      count: hasReport ? Math.max(1, count) : 0,
      statusLabel: hasReport ? "ADA" : "TIADA",
      score: hasReport ? LIBAT_URUS_MAX_SCORE : 0
    };
  }

  return {
    kod_sekolah: kod,
    assessmentYear: yr,
    targetYear,
    hasReport: false,
    count: 0,
    statusLabel: "TIADA",
    score: 0
  };
}

function getSavedPppdmAutoScore(dimensi) {
  const safeDimensi = dimensi && typeof dimensi === "object" ? dimensi : {};
  const saved =
    safeDimensi.pppdm_auto && typeof safeDimensi.pppdm_auto === "object"
      ? safeDimensi.pppdm_auto
      : null;

  if (saved) {
    const penyertaanScore = calculatePppdmPenyertaanScore(saved.penyertaanCount);
    const pencapaianScore = calculatePppdmPencapaianScore(
      saved.negeriCount,
      saved.kebangsaanCount
    );
    return penyertaanScore + pencapaianScore;
  }

  const jawapan =
    safeDimensi.jawapan && typeof safeDimensi.jawapan === "object"
      ? safeDimensi.jawapan
      : {};
  const legacyPenyertaanScore = calculatePppdmPenyertaanScore(
    jawapan.ppdm_bil_penyertaan
  );
  const legacyNeg = Math.max(0, parseInt(jawapan.ppdm_pencapaian_negeri, 10) || 0);
  const legacyKeb = Math.max(0, parseInt(jawapan.ppdm_pencapaian_kebangsaan, 10) || 0);
  const legacyAnt = Math.max(0, parseInt(jawapan.ppdm_pencapaian_antarabangsa, 10) || 0);
  const legacyPencapaianScore =
    legacyAnt > 0 ? 3 : legacyKeb > 0 ? 2 : legacyNeg > 0 ? 1 : 0;

  return legacyPenyertaanScore + legacyPencapaianScore;
}

function resolvePppdmInfo(item) {
  const safeItem = item && typeof item === "object" ? item : {};
  const yr = Number(safeItem.tahun) || getCurrentPenataranYear();
  const targetYear = yr - 1;
  const kod = String(safeItem.kod_sekolah || "").trim().toUpperCase();
  const dimensi =
    safeItem.skor_dimensi && typeof safeItem.skor_dimensi === "object"
      ? safeItem.skor_dimensi
      : {};
  const saved =
    dimensi.pppdm_auto && typeof dimensi.pppdm_auto === "object"
      ? dimensi.pppdm_auto
      : null;

  const yearMap = pppdmMapsByYear[yr];
  if (yearMap && typeof yearMap === "object") {
    const live = yearMap[kod];
    const penyertaanCount = Math.max(0, parseInt(live && live.penyertaanCount, 10) || 0);
    const negeriCount = Math.max(0, parseInt(live && live.negeriCount, 10) || 0);
    const kebangsaanCount = Math.max(0, parseInt(live && live.kebangsaanCount, 10) || 0);
    const penyertaanScore = calculatePppdmPenyertaanScore(penyertaanCount);
    const pencapaianScore = calculatePppdmPencapaianScore(
      negeriCount,
      kebangsaanCount
    );
    return {
      kod_sekolah: kod,
      assessmentYear: yr,
      targetYear,
      penyertaanCount,
      negeriCount,
      kebangsaanCount,
      penyertaanScore,
      pencapaianScore,
      totalAutoScore: penyertaanScore + pencapaianScore,
      programs: Array.isArray(live && live.programs) ? live.programs : []
    };
  }

  if (saved) {
    const penyertaanCount = Math.max(0, parseInt(saved.penyertaanCount, 10) || 0);
    const negeriCount = Math.max(0, parseInt(saved.negeriCount, 10) || 0);
    const kebangsaanCount = Math.max(0, parseInt(saved.kebangsaanCount, 10) || 0);
    const penyertaanScore = calculatePppdmPenyertaanScore(penyertaanCount);
    const pencapaianScore = calculatePppdmPencapaianScore(
      negeriCount,
      kebangsaanCount
    );
    return {
      kod_sekolah: kod,
      assessmentYear: yr,
      targetYear: Number(saved.targetYear) || targetYear,
      penyertaanCount,
      negeriCount,
      kebangsaanCount,
      penyertaanScore,
      pencapaianScore,
      totalAutoScore: penyertaanScore + pencapaianScore,
      programs: Array.isArray(saved.programs) ? saved.programs : []
    };
  }

  const jawapan =
    dimensi.jawapan && typeof dimensi.jawapan === "object" ? dimensi.jawapan : {};
  const legacyCount = Math.max(0, parseInt(jawapan.ppdm_bil_penyertaan, 10) || 0);
  const legacyNeg = Math.max(0, parseInt(jawapan.ppdm_pencapaian_negeri, 10) || 0);
  const legacyKeb = Math.max(0, parseInt(jawapan.ppdm_pencapaian_kebangsaan, 10) || 0);
  const legacyAnt = Math.max(0, parseInt(jawapan.ppdm_pencapaian_antarabangsa, 10) || 0);
  const legacyPenyertaanScore = calculatePppdmPenyertaanScore(legacyCount);
  const legacyPencapaianScore =
    legacyAnt > 0 ? 3 : legacyKeb > 0 ? 2 : legacyNeg > 0 ? 1 : 0;

  return {
    kod_sekolah: kod,
    assessmentYear: yr,
    targetYear,
    penyertaanCount: legacyCount,
    negeriCount: legacyNeg,
    kebangsaanCount: legacyKeb,
    penyertaanScore: legacyPenyertaanScore,
    pencapaianScore: legacyPencapaianScore,
    totalAutoScore: legacyPenyertaanScore + legacyPencapaianScore,
    programs: []
  };
}

function computeEffectivePenataranMetrics(item) {
  const safeItem = item && typeof item === "object" ? item : {};
  const dimensi =
    safeItem.skor_dimensi && typeof safeItem.skor_dimensi === "object"
      ? safeItem.skor_dimensi
      : {};
  const luInfo = resolveLibatUrusInfo(safeItem);
  const ppdmInfo = resolvePppdmInfo(safeItem);
  const savedLuScore = dimensi.libat_urus_delima
    ? Number(dimensi.libat_urus_delima.score) || 0
    : 0;
  const savedPppdmAutoScore = getSavedPppdmAutoScore(dimensi);
  const savedMax = Number(dimensi.skor_maksimum) || 54;
  const rawScore = Number(safeItem.jumlah_skor) || 0;
  const effectiveMax = 57;
  const effectiveScore = Math.max(
    0,
    rawScore - savedLuScore + luInfo.score - savedPppdmAutoScore + ppdmInfo.totalAutoScore
  );
  const isUnchanged =
    savedMax === effectiveMax &&
    savedLuScore === luInfo.score &&
    savedPppdmAutoScore === ppdmInfo.totalAutoScore;
  const pctNum = (effectiveScore / effectiveMax) * 100;
  const effectivePercent = isUnchanged
    ? (safeItem.peratus ?? `${pctNum.toFixed(2)}%`)
    : `${pctNum.toFixed(2)}%`;
  const effectivePenarafan = isUnchanged
    ? (safeItem.penarafan || formatPenarafanFromPercent(pctNum))
    : (rawScore > 0 || luInfo.score > 0 || ppdmInfo.totalAutoScore > 0
        ? formatPenarafanFromPercent(pctNum)
        : (safeItem.penarafan || "1 Bintang (Lemah)"));

  return {
    _libatUrus: luInfo,
    _pppdm: ppdmInfo,
    _effectiveScore: effectiveScore,
    _effectiveMax: effectiveMax,
    _effectivePercent: effectivePercent,
    _effectivePenarafan: effectivePenarafan
  };
}

function mapAndScopePenataranData(rawList) {
  const list = Array.isArray(rawList) ? rawList : [];
  let mapped = list.map((d) => {
    const s = Array.isArray(window.globalDashboardData)
      ? window.globalDashboardData.find((x) => x.kod_sekolah === d.kod_sekolah)
      : null;
    const mappedDaerah =
      (s && s.daerah) ||
      (APP_CONFIG.PPD_MAPPING && APP_CONFIG.PPD_MAPPING[d.kod_sekolah]) ||
      "TIADA REKOD";
    const metrics = computeEffectivePenataranMetrics(d);
    return { ...d, daerah: mappedDaerah, ...metrics };
  });

  const userRole = localStorage.getItem(APP_CONFIG.SESSION.USER_ROLE);
  const userKod = localStorage.getItem(APP_CONFIG.SESSION.USER_KOD);

  if (["ADMIN", "PPD_UNIT"].includes(userRole) && Array.isArray(window.globalDashboardData)) {
    const validSchoolCodes = window.globalDashboardData.map((s) => s.kod_sekolah);
    if (userKod) {
      validSchoolCodes.push(userKod);
    }
    mapped = mapped.filter((p) => validSchoolCodes.includes(p.kod_sekolah));
  }

  return mapped;
}

function syncActiveYearRollover() {
  const currentYear = getCurrentPenataranYear();
  if (currentYear !== lastKnownCurrentYear) {
    lastKnownCurrentYear = currentYear;
    activeTahunPenataran = currentYear;
  }
  return currentYear;
}

async function syncLibatUrusMapsForData(rawList, fallbackYear) {
  const years = [
    ...new Set(
      (Array.isArray(rawList) ? rawList : [])
        .map((r) => Number(r && r.tahun))
        .filter((y) => !Number.isNaN(y) && y >= 2020)
    )
  ];
  if (years.length === 0) {
    years.push(Number(fallbackYear) || getCurrentPenataranYear());
  }

  const entries = await Promise.all(
    years.map(async (yr) => {
      try {
        const res = await PenataranService.getLibatUrusCriteriaMap(yr);
        return [yr, res && res.bySchool ? res.bySchool : {}];
      } catch {
        return [yr, null];
      }
    })
  );

  entries.forEach(([yr, mapObj]) => {
    if (mapObj !== null) {
      libatUrusMapsByYear[yr] = mapObj;
    }
  });
}

async function syncPppdmMapsForData(rawList, fallbackYear) {
  const years = [
    ...new Set(
      (Array.isArray(rawList) ? rawList : [])
        .map((r) => Number(r && r.tahun))
        .filter((y) => !Number.isNaN(y) && y >= 2020)
    )
  ];
  if (years.length === 0) {
    years.push(Number(fallbackYear) || getCurrentPenataranYear());
  }

  const entries = await Promise.all(
    years.map(async (yr) => {
      try {
        const res = await PenataranService.getPppdmCriteriaMap(yr);
        return [yr, res && res.bySchool ? res.bySchool : {}];
      } catch {
        return [yr, null];
      }
    })
  );

  entries.forEach(([yr, mapObj]) => {
    if (mapObj !== null) {
      pppdmMapsByYear[yr] = mapObj;
    }
  });
}

async function silentRefreshPenataran() {
  if (!document.getElementById("tbodyAdminPenataran")) {
    return;
  }
  try {
    await envReady;
    await initDatabaseClient();
    const nowYear = syncActiveYearRollover();
    const [dataRaw, yearsList] = await Promise.all([
      PenataranService.getAll(activeTahunPenataran),
      PenataranService.getAvailableYears()
    ]);
    const fallbackSyncYear =
      activeTahunPenataran === "ALL" ? nowYear : activeTahunPenataran;
    await Promise.all([
      syncLibatUrusMapsForData(dataRaw, fallbackSyncYear),
      syncPppdmMapsForData(dataRaw, fallbackSyncYear)
    ]);
    availableTahunPenataran =
      Array.isArray(yearsList) && yearsList.length > 0 ? yearsList : [nowYear];
    const userRole = localStorage.getItem(APP_CONFIG.SESSION.USER_ROLE);
    renderDaerahDropdownPenataran(userRole);
    masterPenataranList = mapAndScopePenataranData(dataRaw);
    window.applyFilterPenataran();
  } catch {}
}

function ensureRealtimeSync() {
  if (realtimeSubscribed || !RealtimeManager) {
    return;
  }
  realtimeSubscribed = true;

  Promise.all([
    RealtimeManager.subscribeTable({
      key: "admin_penataran_digital",
      table: "smpid_penataran_digital",
      primaryKey: "id",
      cacheStore: "query_cache",
      cachePrefix: "penataran",
      onChange: async () => {
        await silentRefreshPenataran();
      },
      onSync: async () => {
        await silentRefreshPenataran();
      }
    }),
    RealtimeManager.subscribeTable({
      key: "admin_penataran_libat_urus",
      table: "smpid_libat_urus",
      primaryKey: "id",
      cacheStore: "query_cache",
      cachePrefix: "lu_penataran",
      onChange: async () => {
        await silentRefreshPenataran();
      },
      onSync: async () => {
        await silentRefreshPenataran();
      }
    }),
    RealtimeManager.subscribeTable({
      key: "admin_penataran_pppdm_penyertaan",
      table: "smpid_pppdm_penyertaan",
      primaryKey: "id",
      cacheStore: "query_cache",
      cachePrefix: "pppdm_penataran",
      onChange: async () => {
        await silentRefreshPenataran();
      },
      onSync: async () => {
        await silentRefreshPenataran();
      }
    }),
    RealtimeManager.subscribeTable({
      key: "admin_penataran_pppdm_program",
      table: "smpid_pppdm_program",
      primaryKey: "id",
      cacheStore: "query_cache",
      cachePrefix: "pppdm_prog_penataran",
      onChange: async () => {
        await silentRefreshPenataran();
      },
      onSync: async () => {
        await silentRefreshPenataran();
      }
    })
  ]).catch(() => {
    realtimeSubscribed = false;
  });
}

window.muatSenaraiPenataran = async function () {
  const tbody = document.getElementById("tbodyAdminPenataran");
  if (!tbody) {
    return;
  }

  renderTbodyStatus(
    tbody,
    "fas fa-spinner fa-spin mr-2",
    "Menyegerak data pelayan...",
    "p-10 text-center text-sky-600 font-bold animate-pulse"
  );

  try {
    await envReady;
    await initDatabaseClient();

    const nowYear = syncActiveYearRollover();
    const [dataRaw, yearsList] = await Promise.all([
      PenataranService.getAll(activeTahunPenataran),
      PenataranService.getAvailableYears()
    ]);
    const fallbackSyncYear =
      activeTahunPenataran === "ALL" ? nowYear : activeTahunPenataran;
    await Promise.all([
      syncLibatUrusMapsForData(dataRaw, fallbackSyncYear),
      syncPppdmMapsForData(dataRaw, fallbackSyncYear)
    ]);
    availableTahunPenataran =
      Array.isArray(yearsList) && yearsList.length > 0 ? yearsList : [nowYear];
    const userRole = localStorage.getItem(APP_CONFIG.SESSION.USER_ROLE);

    masterPenataranList = mapAndScopePenataranData(dataRaw);

    renderDaerahDropdownPenataran(userRole);
    window.applyFilterPenataran();
    ensureRealtimeSync();
  } catch {
    renderTbodyStatus(
      tbody,
      "fas fa-exclamation-triangle mr-2",
      "Gagal memuatkan data penataran.",
      "p-8 text-center text-red-500 font-bold bg-red-50 border border-red-100 rounded-xl"
    );
  }
};

function renderDaerahDropdownPenataran(userRole) {
  const container = document.getElementById("penataranDaerahFilterContainer");
  if (!container) {
    return;
  }

  container.className = "flex flex-col sm:flex-row items-center gap-2 w-full md:w-auto";
  clearElement(container);

  const currentYear = getCurrentPenataranYear();
  const yearSelect = document.createElement("select");
  yearSelect.id = "filterTahunPenataran";
  yearSelect.className =
    "w-full md:w-48 min-h-[44px] px-4 py-2.5 rounded-xl border border-slate-200 text-xs font-bold outline-none focus:border-sky-500 bg-white text-slate-700 shadow-sm";

  const yearFragment = document.createDocumentFragment();
  const sortedYears = [...new Set([currentYear, ...availableTahunPenataran])].sort(
    (a, b) => b - a
  );

  sortedYears.forEach((yr) => {
    const opt = document.createElement("option");
    opt.value = String(yr);
    opt.textContent =
      yr === currentYear ? `TAHUN ${yr} (TERKINI)` : `ARKIB TAHUN ${yr}`;
    yearFragment.appendChild(opt);
  });

  const allYearsOpt = document.createElement("option");
  allYearsOpt.value = "ALL";
  allYearsOpt.textContent = "SEMUA TAHUN";
  yearFragment.appendChild(allYearsOpt);

  yearSelect.appendChild(yearFragment);
  yearSelect.value =
    String(activeTahunPenataran).toUpperCase() === "ALL"
      ? "ALL"
      : String(activeTahunPenataran);
  yearSelect.addEventListener("change", (e) => {
    window.setTahunPenataran(e.target.value);
  });
  container.appendChild(yearSelect);

  if (["SUPER_ADMIN", "JPNMEL"].includes(userRole)) {
    const select = document.createElement("select");
    select.id = "filterDaerahPenataran";
    select.className =
      "w-full md:w-48 min-h-[44px] px-4 py-2.5 rounded-xl border border-slate-200 text-xs font-bold outline-none focus:border-sky-500 bg-white text-slate-700 shadow-sm";

    const fragment = document.createDocumentFragment();
    const allOpt = document.createElement("option");
    allOpt.value = "ALL";
    allOpt.textContent = "SEMUA DAERAH";
    fragment.appendChild(allOpt);

    if (APP_CONFIG.PPD_MAPPING) {
      const uniqueDaerahs = [...new Set(Object.values(APP_CONFIG.PPD_MAPPING))].sort();
      uniqueDaerahs.forEach((d) => {
        const opt = document.createElement("option");
        opt.value = d;
        opt.textContent = d;
        fragment.appendChild(opt);
      });
    }

    select.appendChild(fragment);
    select.value = activeDaerahPenataran;
    select.addEventListener("change", (e) => {
      window.setDaerahPenataran(e.target.value);
    });

    container.appendChild(select);
  }
}

window.setTahunPenataran = function (tahun) {
  const raw = String(tahun || "").trim().toUpperCase();
  activeTahunPenataran =
    raw === "ALL" ? "ALL" : parseInt(raw, 10) || getCurrentPenataranYear();
  window.muatSenaraiPenataran();
};

window.setDaerahPenataran = function (daerah) {
  activeDaerahPenataran = daerah || "ALL";
  window.applyFilterPenataran();
};

window.setFilterPenataran = function (filter) {
  activePenataranFilter = filter || "ALL";

  ["ALL", "5STAR", "AVG"].forEach((f) => {
    const el = document.getElementById(`card-penataran-${f}`);
    if (el) {
      el.classList.remove(
        "border-sky-400",
        "border-emerald-400",
        "border-amber-400",
        "opacity-100",
        "shadow-md"
      );
      el.classList.add("border-transparent", "opacity-80", "shadow-sm");
    }
  });

  const activeEl = document.getElementById(`card-penataran-${activePenataranFilter}`);
  if (activeEl) {
    activeEl.classList.remove("border-transparent", "opacity-80", "shadow-sm");
    activeEl.classList.add("opacity-100", "shadow-md");
    if (activePenataranFilter === "ALL") {
      activeEl.classList.add("border-sky-400");
    }
    if (activePenataranFilter === "5STAR") {
      activeEl.classList.add("border-emerald-400");
    }
    if (activePenataranFilter === "AVG") {
      activeEl.classList.add("border-amber-400");
    }
  }

  window.applyFilterPenataran();
};

window.applyFilterPenataran = function () {
  const searchEl = document.getElementById("searchPenataran");
  const query = searchEl ? searchEl.value.toUpperCase().trim() : "";

  let baseData = masterPenataranList;
  if (activeDaerahPenataran !== "ALL") {
    baseData = baseData.filter((d) => d.daerah === activeDaerahPenataran);
  }

  kemaskiniKPI(baseData);

  filteredPenataranList = baseData.filter((item) => {
    const penarafanStr = String(item._effectivePenarafan || item.penarafan || "");
    const skorNum = Number(item._effectiveScore ?? item.jumlah_skor) || 0;

    let cardMatch = true;
    if (activePenataranFilter === "5STAR") {
      cardMatch = penarafanStr.includes("5 Bintang");
    } else if (activePenataranFilter === "AVG") {
      cardMatch = skorNum >= purataSemasa;
    }

    let textMatch = true;
    if (query) {
      const nama = String(item.nama_sekolah || "").toUpperCase();
      const kod = String(item.kod_sekolah || "").toUpperCase();
      textMatch = nama.includes(query) || kod.includes(query);
    }

    return cardMatch && textMatch;
  });

  renderJadualPenataran();
};

function kemaskiniKPI(data) {
  purataSemasa = 0;
  if (data.length > 0) {
    const sum = data.reduce(
      (acc, curr) => acc + (Number(curr._effectiveScore ?? curr.jumlah_skor) || 0),
      0
    );
    purataSemasa = Math.round(sum / data.length);
  }

  const totalEl = document.getElementById("kpiPenataranTotal");
  const cemEl = document.getElementById("kpiPenataranCemerlang");
  const avgEl = document.getElementById("kpiPenataranPurata");

  if (totalEl) {
    totalEl.textContent = String(data.length);
  }

  if (cemEl) {
    const cemerlang = data.filter((i) =>
      String(i._effectivePenarafan || i.penarafan || "").includes("5 Bintang")
    ).length;
    cemEl.textContent = String(cemerlang);
  }

  if (avgEl) {
    avgEl.textContent = String(purataSemasa);
  }
}

function renderJadualPenataran() {
  const tbody = document.getElementById("tbodyAdminPenataran");
  if (!tbody) {
    return;
  }

  const emptyTr = document.createElement("tr");
  const emptyTd = document.createElement("td");
  emptyTd.colSpan = 7;
  emptyTd.className = "p-12 text-center text-slate-400 font-medium italic bg-slate-50/50";
  emptyTd.textContent = "Tiada rekod penilaian sekolah ditemui.";
  emptyTr.appendChild(emptyTd);

  const limit = APP_CONFIG.ADMIN_TABLE_LIMIT || 50;
  const senaraiKodPPD = APP_CONFIG.PPD_MAPPING
    ? Object.keys(APP_CONFIG.PPD_MAPPING)
    : ["M010", "M020", "M030"];

  createScrollPager({
    container: tbody,
    items: filteredPenataranList,
    pageSize: limit,
    mode: "table",
    colSpan: 7,
    itemLabel: "sekolah",
    emptyNode: emptyTr,
    renderItem: (item, index) => {
      let displayNama = item.nama_sekolah || item.kod_sekolah || "-";
      if (senaraiKodPPD.includes(item.kod_sekolah)) {
        displayNama =
          APP_CONFIG.PPD_MAPPING && APP_CONFIG.PPD_MAPPING[item.kod_sekolah]
            ? `PPD ${APP_CONFIG.PPD_MAPPING[item.kod_sekolah]}`
            : "PEJABAT PENDIDIKAN DAERAH";
      }

    const penarafanText = String(item._effectivePenarafan || item.penarafan || "");
    let starColor = "text-red-500";
    let bgStyle = "bg-red-50 border-red-200 text-red-700";

    if (penarafanText.includes("5 Bintang")) {
      starColor = "text-emerald-500 drop-shadow-md";
      bgStyle = "bg-emerald-50 border-emerald-200 text-emerald-700";
    } else if (penarafanText.includes("4 Bintang")) {
      starColor = "text-blue-500";
      bgStyle = "bg-blue-50 border-blue-200 text-blue-700";
    } else if (penarafanText.includes("3 Bintang")) {
      starColor = "text-amber-500";
      bgStyle = "bg-amber-50 border-amber-200 text-amber-700";
    } else if (penarafanText.includes("2 Bintang")) {
      starColor = "text-orange-500";
      bgStyle = "bg-orange-50 border-orange-200 text-orange-700";
    }

    const starCount = parseInt(penarafanText.charAt(0), 10) || 1;
    const dateStr = item.updated_at
      ? new Date(item.updated_at).toLocaleDateString("ms-MY", {
          day: "2-digit",
          month: "short",
          year: "numeric"
        })
      : "-";

    const tr = document.createElement("tr");
    tr.className =
      "hover:bg-sky-50/30 transition-colors border-b border-slate-100 last:border-0 group";

    const tdBil = document.createElement("td");
    tdBil.className = "px-6 py-5 text-center font-mono font-bold text-slate-400 align-middle";
    tdBil.textContent = String(index + 1);

    const tdKod = document.createElement("td");
    tdKod.className = "px-6 py-5 font-mono font-black text-slate-600 align-middle";
    const kodBadge = document.createElement("span");
    kodBadge.className =
      "bg-slate-100 border border-slate-200 px-2 py-1 rounded shadow-sm group-hover:border-sky-300 transition-colors";
    kodBadge.textContent = item.kod_sekolah || "-";
    tdKod.appendChild(kodBadge);

    const tdSchool = document.createElement("td");
    tdSchool.className = "px-6 py-5 align-middle min-w-0";

    const schoolDiv = document.createElement("div");
    schoolDiv.className =
      "font-bold text-slate-800 text-sm leading-snug uppercase break-words";
    schoolDiv.textContent = displayNama;

    const metaRow = document.createElement("div");
    metaRow.className = "flex flex-wrap items-center gap-2 mt-1.5";

    const tahunSpan = document.createElement("span");
    tahunSpan.className =
      "text-[9px] font-black px-2 py-0.5 rounded border border-sky-200 bg-sky-50 text-sky-700 uppercase";
    tahunSpan.textContent = `TAHUN ${item.tahun || getCurrentPenataranYear()}`;

    const daerahSpan = document.createElement("span");
    daerahSpan.className =
      "text-[9px] font-bold px-2 py-0.5 rounded border border-slate-200 bg-slate-50 text-slate-500 uppercase";
    daerahSpan.textContent = item.daerah || "TIADA REKOD";

    const dateSpan = document.createElement("span");
    dateSpan.className = "text-[9px] text-slate-400 font-bold tracking-wider uppercase";
    dateSpan.appendChild(createIcon("far fa-clock mr-1"));
    dateSpan.appendChild(document.createTextNode(` Diserah: ${dateStr}`));

    const luInfo = item._libatUrus || resolveLibatUrusInfo(item);
    const luSpan = document.createElement("span");
    luSpan.className = luInfo.hasReport
      ? "text-[9px] font-black px-2 py-0.5 rounded border border-emerald-200 bg-emerald-50 text-emerald-700 uppercase"
      : "text-[9px] font-bold px-2 py-0.5 rounded border border-slate-200 bg-slate-100 text-slate-500 uppercase";
    luSpan.textContent = `LIBAT URUS ${luInfo.targetYear}: ${luInfo.statusLabel} (${luInfo.score}/${LIBAT_URUS_MAX_SCORE})`;

    const ppdmInfo = item._pppdm || resolvePppdmInfo(item);
    const ppdmMaxAuto = PPPDM_PENYERTAAN_MAX_SCORE + PPPDM_PENCAPAIAN_MAX_SCORE;
    const ppdmSpan = document.createElement("span");
    ppdmSpan.className = ppdmInfo.totalAutoScore > 0
      ? "text-[9px] font-black px-2 py-0.5 rounded border border-amber-200 bg-amber-50 text-amber-800 uppercase"
      : "text-[9px] font-bold px-2 py-0.5 rounded border border-slate-200 bg-slate-100 text-slate-500 uppercase";
    ppdmSpan.textContent = `PPDM ${ppdmInfo.targetYear}: ${ppdmInfo.penyertaanCount} PROG | N:${ppdmInfo.negeriCount} K:${ppdmInfo.kebangsaanCount} (${ppdmInfo.totalAutoScore}/${ppdmMaxAuto})`;

    metaRow.appendChild(tahunSpan);
    metaRow.appendChild(daerahSpan);
    metaRow.appendChild(luSpan);
    metaRow.appendChild(ppdmSpan);
    metaRow.appendChild(dateSpan);
    tdSchool.appendChild(schoolDiv);
    tdSchool.appendChild(metaRow);

    const skorMaksimum = Number(item._effectiveMax) || 57;
    const skorSemasa = Number(item._effectiveScore ?? item.jumlah_skor) || 0;

    const tdSkor = document.createElement("td");
    tdSkor.className =
      "px-6 py-5 text-center bg-sky-50/20 align-middle font-black text-sky-700 text-base whitespace-nowrap";
    tdSkor.textContent = `${skorSemasa} / ${skorMaksimum}`;

    const tdPeratus = document.createElement("td");
    tdPeratus.className =
      "px-6 py-5 text-center bg-sky-50/20 align-middle font-bold text-slate-600";
    const displayPeratus = item._effectivePercent ?? item.peratus;
    tdPeratus.textContent =
      displayPeratus !== null && displayPeratus !== undefined
        ? String(displayPeratus)
        : "-";

    const tdStar = document.createElement("td");
    tdStar.className = "px-6 py-4 text-center align-middle";

    const starWrap = document.createElement("div");
    starWrap.className = "mb-1.5";
    for (let i = 0; i < 5; i += 1) {
      starWrap.appendChild(
        createIcon(i < starCount ? `fas fa-star ${starColor} mx-0.5` : "far fa-star text-slate-200 mx-0.5")
      );
    }

    const labelPill = document.createElement("span");
    labelPill.className = `inline-block px-2.5 py-0.5 rounded text-[9px] font-black uppercase tracking-widest border ${bgStyle}`;
    const bracketPart = penarafanText.split("(")[1];
    labelPill.textContent = bracketPart ? bracketPart.replace(")", "") : penarafanText || "-";

    tdStar.appendChild(starWrap);
    tdStar.appendChild(labelPill);

    const tdAction = document.createElement("td");
    tdAction.className = "px-6 py-5 text-center align-middle";

    const actionWrap = document.createElement("div");
    actionWrap.className = "inline-flex items-center justify-center gap-1.5";

    const viewBtn = document.createElement("button");
    viewBtn.type = "button";
    viewBtn.className =
      "min-w-[44px] min-h-[44px] p-2.5 bg-white border border-slate-200 rounded-xl text-slate-500 hover:bg-sky-600 hover:text-white hover:border-sky-600 transition-all shadow-sm group-hover:shadow-md inline-flex items-center justify-center";
    viewBtn.title = "Semak Butiran Pengurusan Digital Sekolah";
    viewBtn.appendChild(createIcon("fas fa-eye"));
    viewBtn.addEventListener("click", () => {
      window.paparButiranPenataran(item.kod_sekolah, item.id);
    });

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className =
      "min-w-[44px] min-h-[44px] p-2.5 bg-white border border-slate-200 rounded-xl text-slate-400 hover:bg-red-500 hover:text-white hover:border-red-500 transition-all shadow-sm group-hover:shadow-md inline-flex items-center justify-center";
    delBtn.title = "Reset (Padam) Rekod Ini";
    delBtn.appendChild(createIcon("fas fa-trash-alt"));
    delBtn.addEventListener("click", () => {
      window.padamRekodPenataran(item.kod_sekolah, item.id);
    });

    actionWrap.appendChild(viewBtn);
    actionWrap.appendChild(delBtn);
    tdAction.appendChild(actionWrap);

    tr.appendChild(tdBil);
    tr.appendChild(tdKod);
    tr.appendChild(tdSchool);
    tr.appendChild(tdSkor);
    tr.appendChild(tdPeratus);
    tr.appendChild(tdStar);
    tr.appendChild(tdAction);
      return tr;
    }
  });
}

function resolveCertMethod3Summary(certStats) {
  const safeStats = certStats && typeof certStats === "object" ? certStats : {};
  const blocked = Boolean(safeStats.blocked);
  const bilGuru = Number(safeStats.bilGuru) || 0;
  const maxPoints = Number(safeStats.maxPoints) || TARGET_GURU_CERTIFICATES.length * 3;

  if (blocked) {
    return {
      blocked: true,
      bilGuru: 0,
      totalPoints: 0,
      maxPoints,
      pointsPercent: 0,
      score: 0,
      breakdownMap: new Map()
    };
  }

  const breakdownMap = new Map();
  if (Array.isArray(safeStats.breakdown)) {
    safeStats.breakdown.forEach((b) => {
      if (b && b.nama) {
        const key = String(b.nama).trim().toUpperCase();
        const jumlah = Number(b.jumlah) || 0;
        const peratus = Number(b.peratus) || 0;
        const mata =
          b.mata !== undefined && b.mata !== null
            ? Number(b.mata)
            : peratus > 70
              ? 3
              : peratus > 30
                ? 2
                : peratus > 0 || jumlah > 0
                  ? 1
                  : 0;
        breakdownMap.set(key, { jumlah, peratus, mata });
      }
    });
  }

  let computedTotalPoints = 0;
  TARGET_GURU_CERTIFICATES.forEach((certName) => {
    const entry = breakdownMap.get(certName);
    if (entry) {
      computedTotalPoints += entry.mata;
    }
  });

  const totalPoints =
    safeStats.totalPoints !== undefined && safeStats.totalPoints !== null
      ? Number(safeStats.totalPoints)
      : computedTotalPoints;
  const pointsPercent =
    safeStats.pointsPercent !== undefined && safeStats.pointsPercent !== null
      ? Number(safeStats.pointsPercent)
      : maxPoints > 0
        ? Number(((totalPoints / maxPoints) * 100).toFixed(2))
        : 0;
  const score = totalPoints >= 10 ? 3 : totalPoints >= 5 ? 2 : totalPoints >= 1 ? 1 : 0;

  return {
    blocked: false,
    bilGuru,
    totalPoints,
    maxPoints,
    pointsPercent,
    score,
    breakdownMap
  };
}

function buildDetailItemList(jawapan, certStats, libatUrusInfo, ppdmInfo) {
  const certSummary = resolveCertMethod3Summary(certStats);
  const safeLu = libatUrusInfo || resolveLibatUrusInfo({});
  const safePppdm = ppdmInfo || resolvePppdmInfo({ skor_dimensi: { jawapan } });
  const dcsMap = {
    BEGINNER_NOVICE: "Beginner Novice",
    INTERMEDIATE_ADVANCED: "Intermediate Advanced",
    INNOVATOR: "Innovator"
  };
  const lamanMap = {
    TIADA: "TIADA",
    ADA: "ADA",
    ADA_DELIMA: "ADA dan dimasukkan pautan ke bahagian Ruang Sekolah di Portal DELIMa 3.0",
    ADA_DELIMA_INTERAKTIF:
      "ADA, dimasukkan pautan ke bahagian Ruang Sekolah di Portal DELIMa 3.0, interaktif dan digunakan oleh warga sekolah secara konsisten"
  };
  const inovasiMap = {
    TIADA: "TIADA",
    NEGERI: "Peringkat Negeri",
    KEBANGSAAN: "Peringkat Kebangsaan",
    ANTARABANGSA: "Peringkat Antarabangsa"
  };

  const items = [
    ["Penyelaras ICT — Jawatankuasa", jawapan.ict_jawatankuasa || "-"],
    ["Penyelaras ICT — Mesyuarat Jawatankuasa", jawapan.ict_mesyuarat || "-"],
    ["Penyelaras ICT — Carta Organisasi", jawapan.ict_carta || "-"],
    ["Penyelaras ICT — Perancangan Tahunan", jawapan.ict_perancangan || "-"],
    ["Penyelaras ICT — MyPortfolio", jawapan.ict_myportfolio || "-"],
    ["Admin DELIMa — Jawatankuasa", jawapan.delima_jawatankuasa || "-"],
    ["Admin DELIMa — Mesyuarat Jawatankuasa", jawapan.delima_mesyuarat || "-"],
    ["Admin DELIMa — Carta Organisasi", jawapan.delima_carta || "-"],
    ["Admin DELIMa — Perancangan Tahunan", jawapan.delima_perancangan || "-"],
    ["Admin DELIMa — MyPortfolio", jawapan.delima_myportfolio || "-"],
    [
      `Admin DELIMa — Laporan Libat Urus DELIMa (Tahun ${safeLu.targetYear})`,
      `${safeLu.statusLabel} (${safeLu.count} laporan | Markah ${safeLu.score}/${LIBAT_URUS_MAX_SCORE})`
    ],
    [
      `PPDM — Bilangan Penyertaan Tahun Sebelum (${safePppdm.targetYear})`,
      `${safePppdm.penyertaanCount} penyertaan (Auto | Markah ${safePppdm.penyertaanScore}/${PPPDM_PENYERTAAN_MAX_SCORE})`
    ],
    [
      `PPDM — Pencapaian Tahun Sebelum (${safePppdm.targetYear}) (Negeri / Kebangsaan)`,
      `Negeri: ${safePppdm.negeriCount} | Kebangsaan: ${safePppdm.kebangsaanCount} (Auto | Markah ${safePppdm.pencapaianScore}/${PPPDM_PENCAPAIAN_MAX_SCORE})`
    ],
    [
      "PPDM — Penyertaan BUKAN PPDM Tahun Sebelum",
      jawapan.bukan_ppdm_status === "ADA"
        ? `ADA (Negeri: ${jawapan.bukan_ppdm_negeri ?? 0} | Kebangsaan: ${jawapan.bukan_ppdm_kebangsaan ?? 0} | Antarabangsa: ${jawapan.bukan_ppdm_antarabangsa ?? 0})`
        : jawapan.bukan_ppdm_status || "-"
    ],
    [
      "DCS — Digital Competency Score (DCS) Tahun Sebelum",
      dcsMap[jawapan.dcs_tahun_sebelum] || "-"
    ],
    [
      "Program Pensijilan — Pensijilan Guru Tahun Sebelum",
      !certSummary.blocked
        ? `${certSummary.totalPoints} Mata (${certSummary.bilGuru} guru | Markah ${certSummary.score}/3)`
        : "Bilangan Guru = 0 (Tiada Kiraan)"
    ],
    [
      "Keistimewaan Sekolah — Pembinaan Laman Rasmi Sekolah",
      lamanMap[jawapan.laman_rasmi_sekolah] || "-"
    ],
    [
      "Keistimewaan Sekolah — Pertandingan Inovasi Digital Pendidikan",
      inovasiMap[jawapan.inovasi_digital_pendidikan] || "-"
    ],
    [
      "Keistimewaan Sekolah — Anugerah Pendigitalan BSTP / SSTP (Tahun Semasa)",
      jawapan.anugerah_bstp_sstp || "-"
    ]
  ];

  return items;
}

function extractComponentBreakdown(dimensi, item = null) {
  const safeDimensi = dimensi && typeof dimensi === "object" ? dimensi : {};
  const komponen = safeDimensi.komponen || {};
  const jawapan = safeDimensi.jawapan || {};
  const certStats = safeDimensi.pensijilan_guru || {};
  const isSeparated = Boolean(komponen.dcs || komponen.pensijilan);
  const luInfo =
    item && item._libatUrus
      ? item._libatUrus
      : resolveLibatUrusInfo(item || { skor_dimensi: safeDimensi });

  const dcsScoreMap = {
    BEGINNER_NOVICE: 1,
    INTERMEDIATE_ADVANCED: 2,
    INNOVATOR: 3
  };
  const legacyDcsScore = jawapan.dcs_tahun_sebelum ? (dcsScoreMap[jawapan.dcs_tahun_sebelum] || 0) : 0;
  const certSummary = resolveCertMethod3Summary(certStats);
  const legacyPensijilanScore = !certSummary.blocked ? certSummary.score : 0;

  const skorIct = komponen.penyelaras_ict ? (Number(komponen.penyelaras_ict.skor) || 0) : 0;
  const maxIct = komponen.penyelaras_ict && komponen.penyelaras_ict.maksimum ? Number(komponen.penyelaras_ict.maksimum) : 15;

  const rawDelimaSkor = komponen.admin_delima ? (Number(komponen.admin_delima.skor) || 0) : 0;
  const savedLuScore = safeDimensi.libat_urus_delima
    ? Number(safeDimensi.libat_urus_delima.score) || 0
    : 0;
  const baseDelimaSkor = Math.max(0, rawDelimaSkor - savedLuScore);
  const skorDelima = baseDelimaSkor + luInfo.score;
  const maxDelima = 18;

  const skorDcs = komponen.dcs ? (Number(komponen.dcs.skor) || 0) : legacyDcsScore;
  const maxDcs = komponen.dcs && komponen.dcs.maksimum ? Number(komponen.dcs.maksimum) : 3;

  const skorPensijilan = komponen.pensijilan ? (Number(komponen.pensijilan.skor) || 0) : legacyPensijilanScore;
  const maxPensijilan = komponen.pensijilan && komponen.pensijilan.maksimum ? Number(komponen.pensijilan.maksimum) : 3;

  const ppdmInfo =
    item && item._pppdm
      ? item._pppdm
      : resolvePppdmInfo(item || { skor_dimensi: safeDimensi });
  const savedPppdmAutoScore = getSavedPppdmAutoScore(safeDimensi);
  const rawPpdmSkor = komponen.ppdm ? (Number(komponen.ppdm.skor) || 0) : 0;
  const basePpdmCombined = isSeparated
    ? rawPpdmSkor
    : Math.max(0, rawPpdmSkor - legacyDcsScore - legacyPensijilanScore);
  const skorPpdm =
    Math.max(0, basePpdmCombined - savedPppdmAutoScore) + ppdmInfo.totalAutoScore;
  const maxPpdm = isSeparated && komponen.ppdm && komponen.ppdm.maksimum ? Number(komponen.ppdm.maksimum) : 9;

  const skorKeistimewaan = komponen.keistimewaan ? (Number(komponen.keistimewaan.skor) || 0) : 0;
  const maxKeistimewaan = komponen.keistimewaan && komponen.keistimewaan.maksimum ? Number(komponen.keistimewaan.maksimum) : 9;

  return {
    skorIct,
    maxIct,
    skorDelima,
    maxDelima,
    skorPpdm,
    maxPpdm,
    skorDcs,
    maxDcs,
    skorPensijilan,
    maxPensijilan,
    skorKeistimewaan,
    maxKeistimewaan
  };
}

function getPenarafanVisualMeta(penarafanText) {
  const text = String(penarafanText || "");
  let starColor = "text-red-500";
  let bgStyle = "bg-red-50 border-red-200 text-red-700";

  if (text.includes("5 Bintang")) {
    starColor = "text-emerald-500 drop-shadow-sm";
    bgStyle = "bg-emerald-50 border-emerald-200 text-emerald-700";
  } else if (text.includes("4 Bintang")) {
    starColor = "text-blue-500";
    bgStyle = "bg-blue-50 border-blue-200 text-blue-700";
  } else if (text.includes("3 Bintang")) {
    starColor = "text-amber-500";
    bgStyle = "bg-amber-50 border-amber-200 text-amber-700";
  } else if (text.includes("2 Bintang")) {
    starColor = "text-orange-500";
    bgStyle = "bg-orange-50 border-orange-200 text-orange-700";
  }

  const parsedStars = parseInt(text.charAt(0), 10);
  const starCount = Number.isNaN(parsedStars) ? 1 : Math.min(5, Math.max(1, parsedStars));

  return {
    starColor,
    bgStyle,
    starCount,
    label: text || "1 BINTANG"
  };
}

function destroyDetailSpiderChart() {
  if (detailSpiderChart) {
    try {
      detailSpiderChart.destroy();
    } catch {}
    detailSpiderChart = null;
  }
}

function renderDetailSpiderChart(canvasEl, breakdown) {
  destroyDetailSpiderChart();
  if (!canvasEl || typeof window === "undefined" || typeof window.Chart !== "function") {
    return;
  }

  const calcPct = (score, max) => {
    const m = Number(max) || 0;
    if (m <= 0) {
      return 0;
    }
    return Number(((Number(score || 0) / m) * 100).toFixed(1));
  };

  const dimensionItems = [
    { label: "Penyelaras ICT", score: breakdown.skorIct, max: breakdown.maxIct },
    { label: "Admin DELIMa", score: breakdown.skorDelima, max: breakdown.maxDelima },
    { label: "PPDM", score: breakdown.skorPpdm, max: breakdown.maxPpdm },
    { label: "DCS", score: breakdown.skorDcs, max: breakdown.maxDcs },
    { label: "Pensijilan", score: breakdown.skorPensijilan, max: breakdown.maxPensijilan },
    { label: "Keistimewaan", score: breakdown.skorKeistimewaan, max: breakdown.maxKeistimewaan }
  ];

  const labels = dimensionItems.map((d) => d.label);
  const percentages = dimensionItems.map((d) => calcPct(d.score, d.max));

  detailSpiderChart = new window.Chart(canvasEl, {
    type: "radar",
    data: {
      labels,
      datasets: [
        {
          label: "Pencapaian Dimensi (%)",
          data: percentages,
          backgroundColor: "rgba(2, 132, 199, 0.20)",
          borderColor: "rgb(2, 132, 199)",
          borderWidth: 2,
          pointBackgroundColor: "rgb(2, 132, 199)",
          pointBorderColor: "#ffffff",
          pointHoverBackgroundColor: "#ffffff",
          pointHoverBorderColor: "rgb(2, 132, 199)",
          pointRadius: 4
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: {
          display: false
        },
        datalabels: {
          display: false
        },
        tooltip: {
          callbacks: {
            label(context) {
              const idx = context.dataIndex;
              const dim = dimensionItems[idx];
              if (!dim) {
                return `${context.parsed.r}%`;
              }
              return ` ${dim.score} / ${dim.max} (${context.parsed.r}%)`;
            }
          }
        }
      },
      scales: {
        r: {
          min: 0,
          max: 100,
          ticks: {
            stepSize: 20,
            backdropColor: "transparent",
            color: "#64748b",
            font: {
              size: 9,
              weight: "bold"
            },
            callback(value) {
              return `${value}%`;
            }
          },
          pointLabels: {
            color: "#1e293b",
            font: {
              size: 10,
              weight: "bold"
            }
          },
          grid: {
            color: "rgba(148, 163, 184, 0.25)"
          },
          angleLines: {
            color: "rgba(148, 163, 184, 0.25)"
          }
        }
      }
    }
  });
}

window.paparButiranPenataran = function (kod, recordId = null) {
  const item =
    (recordId
      ? masterPenataranList.find((r) => String(r.id) === String(recordId))
      : null) || masterPenataranList.find((r) => r.kod_sekolah === kod);
  if (!item) {
    return;
  }

  const dimensi = item.skor_dimensi || {};
  const luInfo = item._libatUrus || resolveLibatUrusInfo(item);
  const ppdmInfo = item._pppdm || resolvePppdmInfo(item);
  const breakdown = extractComponentBreakdown(dimensi, item);
  const jawapan = dimensi.jawapan || {};
  const certStats = dimensi.pensijilan_guru || {};
  const skorMaksimum = Number(item._effectiveMax) || 57;
  const skorSemasa = Number(item._effectiveScore ?? item.jumlah_skor) || 0;
  const displayPeratus = item._effectivePercent ?? item.peratus ?? "0%";
  const starMeta = getPenarafanVisualMeta(item._effectivePenarafan || item.penarafan);

  const wrapper = document.createElement("div");
  wrapper.className = "text-left space-y-4 max-h-[72vh] overflow-y-auto pr-1";

  const topVisualGrid = document.createElement("div");
  topVisualGrid.className = "grid grid-cols-1 md:grid-cols-2 gap-3";

  const starCard = document.createElement("div");
  starCard.className =
    "p-4 rounded-2xl bg-gradient-to-br from-slate-50 to-sky-50/60 border border-slate-200 flex flex-col items-center justify-center text-center";

  const starTitle = document.createElement("div");
  starTitle.className = "text-[10px] font-black uppercase tracking-widest text-slate-400 mb-2";
  starTitle.textContent = "Penarafan Bintang Diterima";
  starCard.appendChild(starTitle);

  const starsRow = document.createElement("div");
  starsRow.className = "flex items-center justify-center gap-1 text-2xl my-1";
  for (let i = 0; i < 5; i += 1) {
    starsRow.appendChild(
      createIcon(i < starMeta.starCount ? `fas fa-star ${starMeta.starColor}` : "far fa-star text-slate-300")
    );
  }
  starCard.appendChild(starsRow);

  const starBadge = document.createElement("span");
  starBadge.className = `mt-2 inline-block px-3 py-1 rounded-full text-xs font-black uppercase tracking-wider border ${starMeta.bgStyle}`;
  starBadge.textContent = starMeta.label;
  starCard.appendChild(starBadge);

  const totalScoreDisplay = document.createElement("div");
  totalScoreDisplay.className = "mt-3 text-2xl font-black text-sky-700";
  totalScoreDisplay.textContent = `${skorSemasa} / ${skorMaksimum} (${displayPeratus})`;
  starCard.appendChild(totalScoreDisplay);

  const subMeta = document.createElement("div");
  subMeta.className = "mt-2 text-[11px] font-bold text-slate-500";
  subMeta.textContent = `Guru: ${item.bil_guru ?? 0} | Murid: ${item.bil_murid ?? 0} • Versi: ${item.schema_versi || dimensi.versi || PENATARAN_SCHEMA_VERSION}`;
  starCard.appendChild(subMeta);

  const spiderCard = document.createElement("div");
  spiderCard.className = "p-4 rounded-2xl bg-white border border-slate-200 flex flex-col";

  const spiderTitle = document.createElement("div");
  spiderTitle.className =
    "text-[10px] font-black uppercase tracking-widest text-slate-400 mb-2 text-center";
  spiderTitle.textContent = "Rumusan Spiderweb Dimensi (%)";
  spiderCard.appendChild(spiderTitle);

  const canvasWrap = document.createElement("div");
  canvasWrap.className = "relative w-full h-56";
  const spiderCanvas = document.createElement("canvas");
  canvasWrap.appendChild(spiderCanvas);
  spiderCard.appendChild(canvasWrap);

  topVisualGrid.appendChild(starCard);
  topVisualGrid.appendChild(spiderCard);
  wrapper.appendChild(topVisualGrid);

  const summaryGrid = document.createElement("div");
  summaryGrid.className = "grid grid-cols-2 sm:grid-cols-3 gap-2.5";

  const componentCards = [
    {
      label: "Penyelaras ICT",
      val: `${breakdown.skorIct} / ${breakdown.maxIct}`
    },
    {
      label: "Admin DELIMa",
      val: `${breakdown.skorDelima} / ${breakdown.maxDelima}`
    },
    {
      label: "PPDM",
      val: `${breakdown.skorPpdm} / ${breakdown.maxPpdm}`
    },
    {
      label: "DCS",
      val: `${breakdown.skorDcs} / ${breakdown.maxDcs}`
    },
    {
      label: "Program Pensijilan",
      val: `${breakdown.skorPensijilan} / ${breakdown.maxPensijilan}`
    },
    {
      label: "Keistimewaan Sekolah",
      val: `${breakdown.skorKeistimewaan} / ${breakdown.maxKeistimewaan}`
    }
  ];

  componentCards.forEach((c) => {
    const card = document.createElement("div");
    card.className = "p-3 rounded-xl bg-slate-50 border border-slate-200 text-center";
    const lbl = document.createElement("div");
    lbl.className = "text-[10px] font-black text-slate-400 uppercase";
    lbl.textContent = c.label;
    const val = document.createElement("div");
    val.className = "text-base font-black text-sky-700 mt-0.5";
    val.textContent = c.val;
    card.appendChild(lbl);
    card.appendChild(val);
    summaryGrid.appendChild(card);
  });
  wrapper.appendChild(summaryGrid);

  const tableWrap = document.createElement("div");
  tableWrap.className = "overflow-x-auto rounded-xl border border-slate-200";
  const table = document.createElement("table");
  table.className = "w-full text-xs text-left";

  const thead = document.createElement("thead");
  thead.className = "bg-slate-100 text-[10px] font-black uppercase text-slate-500 border-b border-slate-200";
  const headTr = document.createElement("tr");
  ["Indikator Pengurusan Digital Sekolah", "Rekod Sekolah"].forEach((h, i) => {
    const th = document.createElement("th");
    th.className = i === 0 ? "px-3 py-2.5" : "px-3 py-2.5 text-right";
    th.textContent = h;
    headTr.appendChild(th);
  });
  thead.appendChild(headTr);
  table.appendChild(thead);

  const tbody = document.createElement("tbody");
  tbody.className = "divide-y divide-slate-100";
  buildDetailItemList(jawapan, certStats, luInfo, ppdmInfo).forEach(([title, answer]) => {
    const tr = document.createElement("tr");
    const td1 = document.createElement("td");
    td1.className = "px-3 py-2 font-semibold text-slate-700";
    td1.textContent = title;
    const td2 = document.createElement("td");
    td2.className = "px-3 py-2 font-bold text-slate-900 text-right";
    td2.textContent = answer;
    tr.appendChild(td1);
    tr.appendChild(td2);
    tbody.appendChild(tr);
  });
  table.appendChild(tbody);
  tableWrap.appendChild(table);
  wrapper.appendChild(tableWrap);

  if (Array.isArray(ppdmInfo.programs) && ppdmInfo.programs.length > 0) {
    const ppdmSection = document.createElement("div");
    ppdmSection.className = "space-y-2";

    const ppdmHeaderBar = document.createElement("div");
    ppdmHeaderBar.className =
      "px-3.5 py-2.5 rounded-xl bg-amber-50 border border-amber-200 flex flex-wrap items-center justify-between gap-2 text-xs font-bold text-amber-900";

    const ppdmHeaderTitle = document.createElement("span");
    ppdmHeaderTitle.textContent = `Senarai Program PPDM Tahun ${ppdmInfo.targetYear} (Semakan Auto)`;

    const ppdmHeaderBadge = document.createElement("span");
    ppdmHeaderBadge.className =
      "px-2.5 py-0.5 rounded-full bg-amber-600 text-white text-[10px] font-black uppercase tracking-wider";
    ppdmHeaderBadge.textContent = `${ppdmInfo.penyertaanCount} Program • Markah ${ppdmInfo.totalAutoScore}/${PPPDM_PENYERTAAN_MAX_SCORE + PPPDM_PENCAPAIAN_MAX_SCORE}`;

    ppdmHeaderBar.appendChild(ppdmHeaderTitle);
    ppdmHeaderBar.appendChild(ppdmHeaderBadge);
    ppdmSection.appendChild(ppdmHeaderBar);

    const ppdmWrap = document.createElement("div");
    ppdmWrap.className = "overflow-x-auto max-h-52 overflow-y-auto rounded-xl border border-slate-200";

    const ppdmTable = document.createElement("table");
    ppdmTable.className = "w-full text-xs text-left";

    const ppdmThead = document.createElement("thead");
    ppdmThead.className =
      "bg-amber-50/70 text-[10px] font-black uppercase text-amber-800 border-b border-amber-100 sticky top-0";
    const ppdmHeadTr = document.createElement("tr");
    ["Nama Program", "Peringkat / Pencapaian"].forEach((h, i) => {
      const th = document.createElement("th");
      th.className = i === 0 ? "px-3 py-2" : "px-3 py-2 text-center";
      th.textContent = h;
      ppdmHeadTr.appendChild(th);
    });
    ppdmThead.appendChild(ppdmHeadTr);
    ppdmTable.appendChild(ppdmThead);

    const ppdmTbody = document.createElement("tbody");
    ppdmTbody.className = "divide-y divide-slate-100";
    ppdmInfo.programs.forEach((prog) => {
      const tr = document.createElement("tr");

      const tdNama = document.createElement("td");
      tdNama.className = "px-3 py-2 font-semibold text-slate-700";
      tdNama.textContent = prog.nama_program || "-";

      const tdStatus = document.createElement("td");
      tdStatus.className = "px-3 py-2 text-center";
      const badge = document.createElement("span");
      const lvl = String(prog.peringkat || "PENYERTAAN").toUpperCase();
      const award = String(prog.pencapaian || "").toUpperCase();
      if (lvl === "KEBANGSAAN") {
        badge.className =
          "inline-block px-2 py-0.5 rounded-md text-[10px] font-black bg-purple-100 text-purple-700 border border-purple-200";
        badge.textContent = award ? `KEBANGSAAN • ${award}` : "KEBANGSAAN";
      } else if (lvl === "NEGERI") {
        badge.className =
          "inline-block px-2 py-0.5 rounded-md text-[10px] font-black bg-blue-100 text-blue-700 border border-blue-200";
        badge.textContent = award ? `NEGERI • ${award}` : "NEGERI";
      } else {
        badge.className =
          "inline-block px-2 py-0.5 rounded-md text-[10px] font-bold bg-slate-100 text-slate-600 border border-slate-200";
        badge.textContent = "PENYERTAAN";
      }
      tdStatus.appendChild(badge);

      tr.appendChild(tdNama);
      tr.appendChild(tdStatus);
      ppdmTbody.appendChild(tr);
    });
    ppdmTable.appendChild(ppdmTbody);
    ppdmWrap.appendChild(ppdmTable);
    ppdmSection.appendChild(ppdmWrap);
    wrapper.appendChild(ppdmSection);
  }

  const certSummary = resolveCertMethod3Summary(certStats);
  const breakdownMap = certSummary.breakdownMap;
  let totalCertCount = 0;

  const certSection = document.createElement("div");
  certSection.className = "space-y-2";

  const certHeaderBar = document.createElement("div");
  certHeaderBar.className =
    "px-3.5 py-2.5 rounded-xl bg-indigo-50 border border-indigo-200 flex flex-wrap items-center justify-between gap-2 text-xs font-bold text-indigo-900";

  const certHeaderTitle = document.createElement("span");
  certHeaderTitle.textContent = "Senarai Mata & Peratusan Pensijilan Profesional Guru";

  const certHeaderMedian = document.createElement("span");
  certHeaderMedian.className =
    "px-2.5 py-0.5 rounded-full bg-indigo-600 text-white text-[10px] font-black uppercase tracking-wider";
  certHeaderMedian.textContent =
    !certSummary.blocked
      ? `Jumlah Mata: ${certSummary.totalPoints} Mata (Julat: 1–4 = 1, 5–9 = 2, ≥10 = 3 | Markah ${certSummary.score}/3 | ${certSummary.bilGuru} Guru)`
      : "Bilangan Guru = 0 (Tiada Kiraan)";

  certHeaderBar.appendChild(certHeaderTitle);
  certHeaderBar.appendChild(certHeaderMedian);
  certSection.appendChild(certHeaderBar);

  const certWrap = document.createElement("div");
  certWrap.className = "overflow-x-auto rounded-xl border border-slate-200";

  const certTable = document.createElement("table");
  certTable.className = "w-full text-xs text-left";

  const certThead = document.createElement("thead");
  certThead.className =
    "bg-indigo-50/70 text-[10px] font-black uppercase text-indigo-800 border-b border-indigo-100";
  const certHeadTr = document.createElement("tr");
  ["Sijil Profesional Guru (17 Sijil)", "Bilangan", "Peratus (%)", "Mata (0–3)"].forEach((h, i) => {
    const th = document.createElement("th");
    th.className = i === 0 ? "px-3 py-2.5" : "px-3 py-2.5 text-center";
    th.textContent = h;
    certHeadTr.appendChild(th);
  });
  certThead.appendChild(certHeadTr);
  certTable.appendChild(certThead);

  const certTbody = document.createElement("tbody");
  certTbody.className = "divide-y divide-slate-100";
  TARGET_GURU_CERTIFICATES.forEach((certName) => {
    const entry = breakdownMap.get(certName) || { jumlah: 0, peratus: 0, mata: 0 };
    const countVal = Number(entry.jumlah) || 0;
    const pctVal = Number(entry.peratus) || 0;
    const mataVal = Number(entry.mata) || 0;
    totalCertCount += countVal;
    const tr = document.createElement("tr");
    if (countVal > 0) {
      tr.className = "bg-indigo-50/30";
    }

    const tdNama = document.createElement("td");
    tdNama.className = "px-3 py-2 font-semibold text-slate-700";
    tdNama.textContent = certName;

    const tdBil = document.createElement("td");
    tdBil.className = "px-3 py-2 text-center font-bold text-slate-800";
    tdBil.textContent = String(countVal);

    const tdPct = document.createElement("td");
    tdPct.className =
      countVal > 0
        ? "px-3 py-2 text-center font-black text-indigo-700"
        : "px-3 py-2 text-center font-bold text-slate-400";
    tdPct.textContent = `${pctVal.toFixed(2)}%`;

    const tdMata = document.createElement("td");
    tdMata.className =
      mataVal > 0
        ? "px-3 py-2 text-center font-black text-emerald-700"
        : "px-3 py-2 text-center font-bold text-slate-400";
    tdMata.textContent = String(mataVal);

    tr.appendChild(tdNama);
    tr.appendChild(tdBil);
    tr.appendChild(tdPct);
    tr.appendChild(tdMata);
    certTbody.appendChild(tr);
  });

  certTable.appendChild(certTbody);

  const certTfoot = document.createElement("tfoot");
  certTfoot.className = "bg-emerald-50 border-t-2 border-emerald-200 font-black text-emerald-900";
  const certFootTr = document.createElement("tr");

  const tdCertFootLabel = document.createElement("td");
  tdCertFootLabel.className = "px-3 py-2.5";
  tdCertFootLabel.textContent = "Jumlah Mata Terkumpul (17 Sijil)";

  const tdCertFootCount = document.createElement("td");
  tdCertFootCount.className = "px-3 py-2.5 text-center text-slate-700";
  tdCertFootCount.textContent = String(totalCertCount);

  const tdCertFootPct = document.createElement("td");
  tdCertFootPct.className = "px-3 py-2.5 text-center text-indigo-700";
  tdCertFootPct.textContent = `${certSummary.pointsPercent.toFixed(2)}%`;

  const tdCertFootPoints = document.createElement("td");
  tdCertFootPoints.className = "px-3 py-2.5 text-center text-emerald-700";
  tdCertFootPoints.textContent = `${certSummary.totalPoints} Mata (${certSummary.score} / 3 Markah)`;

  certFootTr.appendChild(tdCertFootLabel);
  certFootTr.appendChild(tdCertFootCount);
  certFootTr.appendChild(tdCertFootPct);
  certFootTr.appendChild(tdCertFootPoints);
  certTfoot.appendChild(certFootTr);
  certTable.appendChild(certTfoot);

  certWrap.appendChild(certTable);
  certSection.appendChild(certWrap);
  wrapper.appendChild(certSection);

  showAlert({
    title: `${item.nama_sekolah || item.kod_sekolah} (${item.kod_sekolah}) • Tahun ${item.tahun || getCurrentPenataranYear()}`,
    html: wrapper,
    width: "840px",
    confirmButtonText: "Tutup",
    confirmButtonColor: "#0284c7",
    customClass: { popup: "rounded-3xl" },
    didOpen() {
      renderDetailSpiderChart(spiderCanvas, breakdown);
    },
    willClose() {
      destroyDetailSpiderChart();
    }
  });
};

window.padamRekodPenataran = async function (kod, recordId = null) {
  const isObj = kod && typeof kod === "object";
  const rawKod = isObj ? (kod.kod_sekolah || "") : kod;
  const rawId = isObj ? (kod.id || recordId) : recordId;

  if (deleteBusy || (!rawKod && !rawId)) {
    return;
  }

  const normalizedKod = String(rawKod || "").trim().toUpperCase();
  const matchedItem = masterPenataranList.find(
    (r) =>
      (rawId && String(r.id) === String(rawId)) ||
      (normalizedKod && String(r.kod_sekolah || "").trim().toUpperCase() === normalizedKod)
  );
  const resolvedRecordId = rawId || (matchedItem ? matchedItem.id : null);
  const resolvedTargetYear =
    matchedItem && matchedItem.tahun
      ? Number(matchedItem.tahun)
      : activeTahunPenataran === "ALL"
        ? getCurrentPenataranYear()
        : Number(activeTahunPenataran) || getCurrentPenataranYear();
  const displayKod = normalizedKod || (matchedItem && matchedItem.kod_sekolah ? String(matchedItem.kod_sekolah).trim().toUpperCase() : "REKOD");
  const schoolTitle = matchedItem && matchedItem.nama_sekolah ? `${matchedItem.nama_sekolah} (${displayKod})` : displayKod;

  const result = await showAlert({
    title: `Reset Markah ${schoolTitle}?`,
    text: "Tindakan ini akan memadam rekod penilaian dan menetapkan semula markah sekolah ini kepada sifar secara kekal.",
    icon: "warning",
    showCancelButton: true,
    confirmButtonColor: "#ef4444",
    confirmButtonText: "Ya, Padam & Reset",
    cancelButtonText: "Batal",
    customClass: { popup: "rounded-3xl" }
  });

  if (!result || !result.isConfirmed) {
    return;
  }

  deleteBusy = true;
  toggleLoading(true);
  try {
    await envReady;
    await initDatabaseClient();
    await PenataranService.resetSchoolRecord(
      displayKod === "REKOD" ? "" : displayKod,
      resolvedRecordId,
      resolvedTargetYear
    );

    masterPenataranList = masterPenataranList.filter((r) => {
      if (resolvedRecordId) {
        return String(r.id) !== String(resolvedRecordId);
      }
      const sameKod = displayKod !== "REKOD" && String(r.kod_sekolah || "").trim().toUpperCase() === displayKod;
      return !sameKod;
    });
    window.applyFilterPenataran();
    toggleLoading(false);

    await showAlert({
      icon: "success",
      title: "Markah Direset",
      text: `Rekod dan markah bagi ${displayKod} telah dipadam dan ditetapkan semula.`,
      timer: 1500,
      showConfirmButton: false
    });

    await window.muatSenaraiPenataran();
  } catch (err) {
    toggleLoading(false);
    showAlert({
      icon: "error",
      title: "Ralat Sistem",
      text: err && err.message ? err.message : "Gagal memadam dan menetapkan semula rekod sekolah."
    });
  } finally {
    deleteBusy = false;
  }
};

window.eksportPenataranCSV = function () {
  if (!filteredPenataranList || filteredPenataranList.length === 0) {
    showAlert({
      icon: "info",
      title: "Tiada Data",
      text: "Jadual kosong."
    });
    return;
  }

  let csvContent =
    `BIL,TAHUN,KOD SEKOLAH,NAMA SEKOLAH,DAERAH,BIL GURU,BIL MURID,TARIKH SERAHAN,SKOR PENYELARAS ICT (MAX 15),SKOR ADMIN DELIMA (MAX 18),STATUS LIBAT URUS DELIMA (TAHUN SEBELUM),BIL LAPORAN LIBAT URUS,SKOR LIBAT URUS DELIMA (MAX 3),BIL PENYERTAAN PPDM (TAHUN SEBELUM),SKOR PENYERTAAN PPDM (MAX 3),BIL PENCAPAIAN PPDM NEGERI,BIL PENCAPAIAN PPDM KEBANGSAAN,SKOR PENCAPAIAN PPDM (MAX 3),SKOR PPDM (MAX 9),SKOR DCS (MAX 3),SKOR PROGRAM PENSIJILAN (MAX 3),SKOR KEISTIMEWAAN SEKOLAH (MAX 9),JUMLAH MATA PENSIJILAN,PERATUS MATA PENSIJILAN (%),JUMLAH SKOR (MAX 57),PERATUS,PENARAFAN BINTANG,${TARGET_GURU_CERTIFICATES.map((c) => `"${c}"`).join(",")}\n`;

  const senaraiKodPPD = APP_CONFIG.PPD_MAPPING
    ? Object.keys(APP_CONFIG.PPD_MAPPING)
    : ["M010", "M020", "M030"];

  filteredPenataranList.forEach((s, index) => {
    let displayNama = s.nama_sekolah || s.kod_sekolah || "";
    if (senaraiKodPPD.includes(s.kod_sekolah)) {
      displayNama =
        APP_CONFIG.PPD_MAPPING && APP_CONFIG.PPD_MAPPING[s.kod_sekolah]
          ? `PPD ${APP_CONFIG.PPD_MAPPING[s.kod_sekolah]}`
          : "PEJABAT PENDIDIKAN DAERAH";
    }

    const cleanNama = `"${String(displayNama).replace(/"/g, '""')}"`;
    const tarikh = s.updated_at ? new Date(s.updated_at).toLocaleDateString("ms-MY") : "-";
    const dimensi = s.skor_dimensi || {};
    const luInfo = s._libatUrus || resolveLibatUrusInfo(s);
    const ppdmInfo = s._pppdm || resolvePppdmInfo(s);
    const breakdown = extractComponentBreakdown(dimensi, s);
    const effectiveSkor = Number(s._effectiveScore ?? s.jumlah_skor) || 0;
    const effectivePeratus = s._effectivePercent ?? s.peratus ?? 0;
    const effectivePenarafan = String(s._effectivePenarafan || s.penarafan || "").replace(/,/g, "");
    const certStats = dimensi.pensijilan_guru || {};
    const certSummary = resolveCertMethod3Summary(certStats);
    const certPointsDisplay = certSummary.blocked
      ? "0 (BIL GURU = 0)"
      : certSummary.totalPoints;
    const certPointsPctDisplay = certSummary.blocked
      ? "0"
      : certSummary.pointsPercent.toFixed(2);
    const certCounts = TARGET_GURU_CERTIFICATES.map((certName) => {
      if (certSummary.blocked) {
        return 0;
      }
      const entry = certSummary.breakdownMap.get(certName);
      return entry ? entry.jumlah : 0;
    });

    const row = [
      index + 1,
      s.tahun || getCurrentPenataranYear(),
      s.kod_sekolah || "",
      cleanNama,
      s.daerah || "",
      s.bil_guru ?? 0,
      s.bil_murid ?? 0,
      tarikh,
      breakdown.skorIct,
      breakdown.skorDelima,
      luInfo.statusLabel,
      luInfo.count,
      luInfo.score,
      ppdmInfo.penyertaanCount,
      ppdmInfo.penyertaanScore,
      ppdmInfo.negeriCount,
      ppdmInfo.kebangsaanCount,
      ppdmInfo.pencapaianScore,
      breakdown.skorPpdm,
      breakdown.skorDcs,
      breakdown.skorPensijilan,
      breakdown.skorKeistimewaan,
      `"${String(certPointsDisplay).replace(/"/g, '""')}"`,
      `"${String(certPointsPctDisplay).replace(/"/g, '""')}"`,
      effectiveSkor,
      effectivePeratus,
      effectivePenarafan,
      ...certCounts
    ];
    csvContent += row.join(",") + "\n";
  });

  const blob = new Blob(["\uFEFF" + csvContent], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  try {
    const link = document.createElement("a");
    link.href = url;
    link.download = `Pemantauan_Penataran_Digital_${activeTahunPenataran}_${new Date().toISOString().slice(0, 10)}.csv`;
    link.style.display = "none";
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  } finally {
    setTimeout(() => {
      URL.revokeObjectURL(url);
    }, 0);
  }
};