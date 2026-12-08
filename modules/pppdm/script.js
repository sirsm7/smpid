/**
 * modules/pppdm/script.js
 * Logik Papan Pemuka Analisa PPPDM (Modular Version - Diperluaskan dengan Tab Program & Kad SR/SM)
 * --- UPDATE V2.1 (RBAC DAERAH) ---
 * 1. Tapisan Global: Mengimplementasikan tapisan berasaskan daerah (PPD_MAPPING).
 * 2. Pembersihan Hardcode: Menukar rujukan statik 'M030' kepada senarai dinamik PPD.
 * 3. Filter Interaktif Daerah: Dihidupkan untuk SUPER_ADMIN & JPNMEL. Data Program & KPI kini dinamik mengikut daerah!
 */

import { envReady } from '/js/config/config.js';
import { initDatabaseClient, getDatabaseClient } from '/js/core/db.js';
import { APP_CONFIG } from '/js/config/app.config.js';

let db = null;
let globalData = [];
let filteredDataForCSV = []; 
let processedSchools = {};

let programStats = {};
let schoolTypeMap = {};
let schoolDaerahMap = {};

let activeCardFilter = 'ALL';
let activeJenisFilter = 'ALL';
let yearCurrent = new Date().getFullYear();
let yearPrev = yearCurrent - 1;
let availableYears = [yearCurrent];
let hasUserSelectedYear = false;
let activeDetailSchoolKod = null;
let validSchoolsList = [];
let pppdmProgramsList = [];
let selectedBulkSchoolCodes = new Set();
let parsedCsvValidRows = [];
let programSubmitBusy = false;
let penyertaanSubmitBusy = false;
const ADMIN_ROLES = ['SUPER_ADMIN', 'ADMIN', 'PPD_UNIT', 'JPNMEL'];

function clearElement(el) {
    if (!el) return;
    while (el.firstChild) {
        el.removeChild(el.firstChild);
    }
}

function toUpperText(val, fallback = '') {
    const str = val !== null && val !== undefined ? String(val).trim() : '';
    return (str || fallback).toUpperCase();
}

document.addEventListener('DOMContentLoaded', async () => {
    await envReady;
    db = (await initDatabaseClient()) || getDatabaseClient();
    if (!db) {
        Swal.fire("RALAT SISTEM", "GAGAL MENYAMBUNG KE PANGKALAN DATA. SILA MUAT SEMULA.", "error");
        return;
    }
    initAdminPppdmAccess();
    const selectTahun = document.getElementById('selectTahunPenyertaanPppdm');
    const selectProgram = document.getElementById('selectProgramPenyertaanPppdm');
    if (selectTahun) {
        selectTahun.addEventListener('change', () => {
            syncExistingChecklistSelection();
        });
    }
    if (selectProgram) {
        selectProgram.addEventListener('change', () => {
            syncExistingChecklistSelection();
        });
    }
    await fetchData();
});

function classifyJenisSekolah(rawJenis) {
    if (!rawJenis) return 'LAIN';
    const jenis = String(rawJenis).toUpperCase().trim();
    const srExact = ['SK', 'SJKC', 'SJKT', 'SJK(C)', 'SJK(T)', 'SR SABK', 'SABK (SR)', 'SK KHAS', 'SK ASLI'];
    const smExact = ['SMK', 'SBP', 'SM SABK', 'SABK (SM)', 'SMKA', 'SMT', 'KV', 'KOLEJ VOKASIONAL', 'SM KHAS'];
    if (srExact.includes(jenis) || jenis.startsWith('SK ') || jenis.startsWith('SJK')) {
        return 'SR';
    }
    if (smExact.includes(jenis) || jenis.startsWith('SMK') || jenis.startsWith('SM ')) {
        return 'SM';
    }
    return 'LAIN';
}

function buildSchoolMetadataMap(sekolahData) {
    schoolTypeMap = {};
    schoolDaerahMap = {};

    sekolahData.forEach(s => {
        schoolDaerahMap[s.kod_sekolah] = s.daerah || 'TIADA REKOD';
        schoolTypeMap[s.kod_sekolah] = classifyJenisSekolah(s.jenis_sekolah);
    });
}

function getSchoolType(kod) {
    if (!kod) return 'LAIN';
    return schoolTypeMap[kod] || 'LAIN';
}

function getSchoolDaerah(kod) {
    if (!kod) return 'TIADA REKOD';
    return schoolDaerahMap[kod] || 'TIADA REKOD';
}

async function fetchData() {
    try {
        await envReady;
        db = (await initDatabaseClient()) || getDatabaseClient();
        if (!db) {
            throw new Error("Klien pangkalan data gagal dimulakan.");
        }

        const [resAnalisa, resSekolah] = await Promise.all([
            db.from('view_smpid_pppdm_analisa').select('*'),
            db.from('smpid_sekolah_data').select('kod_sekolah, nama_sekolah, jenis_sekolah, daerah, parlimen')
        ]);

        if (resAnalisa.error) throw resAnalisa.error;
        if (resSekolah.error) throw resSekolah.error;

        let sekolahDataRaw = resSekolah.data;
        let analisaDataRaw = resAnalisa.data;

        const userRole = localStorage.getItem(APP_CONFIG.SESSION.USER_ROLE);
        const userKod = localStorage.getItem(APP_CONFIG.SESSION.USER_KOD);

        if (['ADMIN', 'PPD_UNIT'].includes(userRole) && userKod && APP_CONFIG.PPD_MAPPING && APP_CONFIG.PPD_MAPPING[userKod]) {
            const daerahDibenarkan = APP_CONFIG.PPD_MAPPING[userKod];
            
            sekolahDataRaw = sekolahDataRaw.filter(s => s.daerah === daerahDibenarkan || s.kod_sekolah === userKod);
            const validSchoolCodes = sekolahDataRaw.map(s => s.kod_sekolah);
            analisaDataRaw = analisaDataRaw.filter(a => validSchoolCodes.includes(a.kod_sekolah));
        }

        buildSchoolMetadataMap(sekolahDataRaw);
        const senaraiKodPPD = APP_CONFIG.PPD_MAPPING ? Object.keys(APP_CONFIG.PPD_MAPPING) : ['M010', 'M020', 'M030'];
        validSchoolsList = (sekolahDataRaw || [])
            .filter(s => s && s.kod_sekolah && !senaraiKodPPD.includes(s.kod_sekolah))
            .sort((a, b) => String(a.nama_sekolah || a.kod_sekolah).localeCompare(String(b.nama_sekolah || b.kod_sekolah)));
        
        const data = analisaDataRaw;
        const calYear = new Date().getFullYear();
        const yearSet = new Set([calYear]);
        (data || []).forEach(row => {
            const yr = Number(row && row.tahun);
            if (!Number.isNaN(yr) && yr > 0) {
                yearSet.add(yr);
            }
        });
        availableYears = [...yearSet].sort((a, b) => b - a);

        if (!hasUserSelectedYear || !availableYears.includes(yearCurrent)) {
            yearCurrent = availableYears.includes(calYear) ? calYear : availableYears[0];
        }
        yearPrev = yearCurrent - 1;

        populateTahunAnalisaFilter();
        updateYearLabels();
        processData(data);
        populateDaerahFilter();
        
        window.setCardFilter(activeCardFilter);

    } catch {
        const tableBody = document.getElementById('comparisonTableBody');
        if (tableBody) {
            clearElement(tableBody);
            const tr = document.createElement('tr');
            const td = document.createElement('td');
            td.colSpan = 6;
            td.className = 'p-8 text-center text-red-500 font-bold';
            td.textContent = 'RALAT MEMUATKAN DATA. SILA SEMAK SAMBUNGAN INTERNET.';
            tr.appendChild(td);
            tableBody.appendChild(tr);
        }
    }
}

function updateYearLabels() {
    const ids = {
        'badgeCurrentYearFilter': String(yearCurrent),
        'header-year-curr': `${yearCurrent} (TERKINI)`,
        'header-year-prev': `${yearPrev} (TERDAHULU)`,
        'label-year-active': String(yearCurrent),
        'label-year-acts': String(yearCurrent),
        'label-year-trans': String(yearCurrent),
        'label-year-zero': String(yearCurrent),
        'detail-lbl-curr': `TAHUN ${yearCurrent}`,
        'detail-lbl-prev': `TAHUN ${yearPrev}`,
        'header-prog-curr': `TAHUN ${yearCurrent}`,
        'header-prog-prev': `TAHUN ${yearPrev}`,
        'lblAdminPppdmYear': String(yearCurrent)
    };

    for (const [id, text] of Object.entries(ids)) {
        const el = document.getElementById(id);
        if (el) el.textContent = toUpperText(text);
    }
}

function populateTahunAnalisaFilter() {
    const calYear = new Date().getFullYear();
    const selectIds = ['filterTahunPppdm', 'filterProgramTahun'];

    selectIds.forEach(selectId => {
        const select = document.getElementById(selectId);
        if (!select) return;
        clearElement(select);

        const fragment = document.createDocumentFragment();
        availableYears.forEach(yr => {
            const opt = document.createElement('option');
            opt.value = String(yr);
            opt.textContent = yr === calYear ? `TAHUN ${yr} (SEMASA)` : `TAHUN ${yr}`;
            fragment.appendChild(opt);
        });
        select.appendChild(fragment);
        select.value = String(yearCurrent);
    });
}

window.setTahunAnalisa = function(tahunVal) {
    const parsedYear = parseInt(tahunVal, 10);
    if (Number.isNaN(parsedYear)) return;

    hasUserSelectedYear = true;
    yearCurrent = parsedYear;
    yearPrev = yearCurrent - 1;

    ['filterTahunPppdm', 'filterProgramTahun'].forEach(selectId => {
        const select = document.getElementById(selectId);
        if (select && select.value !== String(yearCurrent)) {
            select.value = String(yearCurrent);
        }
    });

    updateYearLabels();
    window.setCardFilter(activeCardFilter);

    const detailCard = document.getElementById('schoolDetailCard');
    if (detailCard && !detailCard.classList.contains('hidden') && activeDetailSchoolKod && processedSchools[activeDetailSchoolKod]) {
        populateDetailCard(processedSchools[activeDetailSchoolKod]);
    }
};

// 2. PROSES DATA INDUK (SEKOLAH & AKTIVITI)
function processData(rawData) {
    processedSchools = {};
    const senaraiKodPPD = APP_CONFIG.PPD_MAPPING ? Object.keys(APP_CONFIG.PPD_MAPPING) : ['M010', 'M020', 'M030'];
    
    rawData.forEach(row => {
        // Buang aktiviti oleh PPD itu sendiri untuk analisa sekolah
        if (senaraiKodPPD.includes(row.kod_sekolah)) return; 

        const sType = getSchoolType(row.kod_sekolah);
        const sDaerah = getSchoolDaerah(row.kod_sekolah);

        if (!processedSchools[row.kod_sekolah]) {
            processedSchools[row.kod_sekolah] = {
                kod: toUpperText(row.kod_sekolah),
                nama: toUpperText(row.nama_sekolah, row.kod_sekolah),
                parlimen: toUpperText(row.parlimen, 'LAIN-LAIN'),
                type: sType,
                daerah: toUpperText(sDaerah, 'TIADA REKOD'),
                scores: {},
                activities: []
            };
            processedSchools[row.kod_sekolah].scores[yearCurrent] = 0;
            processedSchools[row.kod_sekolah].scores[yearPrev] = 0;
        }

        if (row.nama_program) {
            if (row.tahun) {
                processedSchools[row.kod_sekolah].scores[row.tahun] = (processedSchools[row.kod_sekolah].scores[row.tahun] || 0) + 1;
            }
            processedSchools[row.kod_sekolah].activities.push({
                tahun: row.tahun,
                program: toUpperText(row.nama_program)
            });
        }
    });

    globalData = Object.values(processedSchools);
    populateParlimenFilter();
}

function populateDaerahFilter() {
    const select = document.getElementById('filterDaerah');
    if(!select) return;

    const userRole = localStorage.getItem(APP_CONFIG.SESSION.USER_ROLE);
    if (['SUPER_ADMIN', 'JPNMEL'].includes(userRole)) {
        select.classList.remove('hidden');
        clearElement(select);
        const fragment = document.createDocumentFragment();
        const defaultOpt = document.createElement('option');
        defaultOpt.value = 'ALL';
        defaultOpt.textContent = 'SEMUA DAERAH';
        fragment.appendChild(defaultOpt);

        if (APP_CONFIG.PPD_MAPPING) {
            const uniqueDaerahs = [...new Set(Object.values(APP_CONFIG.PPD_MAPPING))].sort();
            uniqueDaerahs.forEach(d => {
                const opt = document.createElement('option');
                opt.value = d;
                opt.textContent = toUpperText(d);
                fragment.appendChild(opt);
            });
        }
        select.appendChild(fragment);
    } else {
        select.classList.add('hidden');
    }
}

function populateParlimenFilter() {
    const parlimenSet = new Set(globalData.map(s => s.parlimen));
    const parlimenArray = [...parlimenSet].sort();

    const select = document.getElementById('filterParlimen');
    if(!select) return;

    clearElement(select);
    const fragment = document.createDocumentFragment();
    const defaultOpt = document.createElement('option');
    defaultOpt.value = 'ALL';
    defaultOpt.textContent = 'SEMUA PARLIMEN';
    fragment.appendChild(defaultOpt);

    parlimenArray.forEach(p => {
        const opt = document.createElement('option');
        opt.value = p;
        opt.textContent = toUpperText(p);
        fragment.appendChild(opt);
    });
    select.appendChild(fragment);
}

function updateKPICards(dataList) {
    const totalSchools = dataList.length;
    const allSr = dataList.filter(s => s.type === 'SR').length;
    const allSm = dataList.filter(s => s.type === 'SM').length;

    const activeSchoolsList = dataList.filter(s => (s.scores[yearCurrent] || 0) > 0);
    const activeSchoolsCount = activeSchoolsList.length;
    const activeSr = activeSchoolsList.filter(s => s.type === 'SR').length;
    const activeSm = activeSchoolsList.filter(s => s.type === 'SM').length;

    const totalActs = dataList.reduce((acc, s) => acc + (s.scores[yearCurrent] || 0), 0);
    const actsSr = dataList.filter(s => s.type === 'SR').reduce((acc, s) => acc + (s.scores[yearCurrent] || 0), 0);
    const actsSm = dataList.filter(s => s.type === 'SM').reduce((acc, s) => acc + (s.scores[yearCurrent] || 0), 0);

    const transformList = dataList.filter(s => (s.scores[yearCurrent] || 0) > (s.scores[yearPrev] || 0));
    const transformCount = transformList.length;
    const transSr = transformList.filter(s => s.type === 'SR').length;
    const transSm = transformList.filter(s => s.type === 'SM').length;

    const zeroList = dataList.filter(s => (s.scores[yearCurrent] || 0) === 0);
    const zeroCount = zeroList.length;
    const zeroSr = zeroList.filter(s => s.type === 'SR').length;
    const zeroSm = zeroList.filter(s => s.type === 'SM').length;

    const setTxt = (id, val) => {
        const el = document.getElementById(id);
        if (el) el.textContent = String(val);
    };
    
    setTxt('kpi-total-schools', totalSchools);
    setTxt('kpi-active-schools', activeSchoolsCount);
    setTxt('kpi-total-acts', totalActs);
    setTxt('kpi-transform', transformCount);
    setTxt('kpi-zero', zeroCount);

    const subLabel = activeJenisFilter === 'SM'
        ? 'SEKOLAH MENENGAH'
        : activeJenisFilter === 'SR'
            ? 'SEKOLAH RENDAH'
            : 'POPULASI SEMASA';
    setTxt('kpi-all-sub', subLabel);

    setTxt('kpi-all-sr', `SR: ${allSr}`);
    setTxt('kpi-all-sm', `SM: ${allSm}`);
    setTxt('kpi-active-sr', `SR: ${activeSr}`);
    setTxt('kpi-active-sm', `SM: ${activeSm}`);
    setTxt('kpi-acts-sr', `SR: ${actsSr}`);
    setTxt('kpi-acts-sm', `SM: ${actsSm}`);
    setTxt('kpi-trans-sr', `SR: ${transSr}`);
    setTxt('kpi-trans-sm', `SM: ${transSm}`);
    setTxt('kpi-zero-sr', `SR: ${zeroSr}`);
    setTxt('kpi-zero-sm', `SM: ${zeroSm}`);
}

function rebuildProgramStats(dataList) {
    programStats = {};
    dataList.forEach(s => {
        s.activities.forEach(act => {
            const progName = act.program.trim().toUpperCase();
            const year = act.tahun;
            const sType = s.type;

            if (!programStats[progName]) {
                programStats[progName] = {};
            }
            if (!programStats[progName][year]) {
                programStats[progName][year] = { SR: 0, SM: 0, LAIN: 0, Total: 0 };
            }
            programStats[progName][year][sType] = (programStats[progName][year][sType] || 0) + 1;
            programStats[progName][year].Total++;
        });
    });
}

window.setJenisSekolahFilter = function(jenis) {
    const normalized = ['ALL', 'SM', 'SR'].includes(jenis) ? jenis : 'ALL';
    activeJenisFilter = normalized;

    ['ALL', 'SM', 'SR'].forEach(item => {
        const btn = document.getElementById(`btn-jenis-${item}`);
        if (!btn) return;
        if (item === normalized) {
            btn.className = 'jenis-filter-btn min-h-[44px] px-4 py-2 rounded-lg text-xs font-black bg-indigo-600 text-white shadow-sm transition';
        } else {
            btn.className = 'jenis-filter-btn min-h-[44px] px-4 py-2 rounded-lg text-xs font-bold text-slate-600 hover:text-indigo-700 transition';
        }
    });

    const programSelect = document.getElementById('filterProgramJenis');
    if (programSelect && programSelect.value !== normalized) {
        programSelect.value = normalized;
    }

    window.setCardFilter(activeCardFilter);
};

window.setCardFilter = function(type) {
    const validCards = ['ALL', 'ACTIVE', 'TOTAL_ACTS', 'TRANSFORM', 'ZERO'];
    activeCardFilter = validCards.includes(type) ? type : 'ALL';
    
    validCards.forEach(c => {
        const el = document.getElementById(`card-${c}`);
        if (el) el.classList.remove('ring-4', 'ring-offset-2', 'ring-indigo-300', 'active-filter');
    });

    const activeEl = document.getElementById(`card-${activeCardFilter}`);
    if (activeEl) activeEl.classList.add('active-filter', 'ring-4', 'ring-offset-2', 'ring-indigo-300');

    const jenisTag = activeJenisFilter === 'SM'
        ? ' [SM]'
        : activeJenisFilter === 'SR'
            ? ' [SR]'
            : '';

    const statusLabels = {
        'ALL': `SEMUA SEKOLAH${jenisTag}`,
        'ACTIVE': `SEKOLAH TERLIBAT TAHUN ${yearCurrent}${jenisTag}`,
        'TOTAL_ACTS': `PENYERTAAN TAHUN ${yearCurrent}${jenisTag}`,
        'TRANSFORM': `SEKOLAH MENINGKAT (${yearCurrent} VS ${yearPrev})${jenisTag}`,
        'ZERO': `TIADA REKOD TAHUN ${yearCurrent}${jenisTag}`
    };
    
    const labelEl = document.getElementById('displayFilterStatus');
    if (labelEl) {
        labelEl.textContent = statusLabels[activeCardFilter] || activeCardFilter;
        labelEl.className = "uppercase font-extrabold ml-1";
        if (activeCardFilter === 'ZERO') labelEl.classList.add('text-red-600');
        else if (activeCardFilter === 'TRANSFORM') labelEl.classList.add('text-orange-500');
        else if (activeJenisFilter === 'SM') labelEl.classList.add('text-fuchsia-600');
        else if (activeJenisFilter === 'SR') labelEl.classList.add('text-cyan-600');
        else labelEl.classList.add('text-blue-600');
    }

    applyFilters();
};

window.applyFilters = function() {
    const parlimenFilter = document.getElementById('filterParlimen')?.value || 'ALL';
    const daerahFilter = document.getElementById('filterDaerah')?.value || 'ALL';

    let baseFiltered = [...globalData];

    if (daerahFilter !== 'ALL') {
        baseFiltered = baseFiltered.filter(s => s.daerah === daerahFilter);
    }
    if (parlimenFilter !== 'ALL') {
        baseFiltered = baseFiltered.filter(s => s.parlimen === parlimenFilter);
    }
    if (activeJenisFilter !== 'ALL') {
        baseFiltered = baseFiltered.filter(s => s.type === activeJenisFilter);
    }

    updateKPICards(baseFiltered);
    rebuildProgramStats(baseFiltered);
    renderProgramTable();

    let tableFiltered = [...baseFiltered];
    
    if (activeCardFilter === 'ACTIVE') {
        tableFiltered = tableFiltered.filter(s => (s.scores[yearCurrent] || 0) > 0);
        tableFiltered.sort((a, b) => (b.scores[yearCurrent] || 0) - (a.scores[yearCurrent] || 0));
    } 
    else if (activeCardFilter === 'TOTAL_ACTS') {
        tableFiltered = tableFiltered.filter(s => (s.scores[yearCurrent] || 0) > 0);
        tableFiltered.sort((a, b) => (b.scores[yearCurrent] || 0) - (a.scores[yearCurrent] || 0));
    }
    else if (activeCardFilter === 'TRANSFORM') {
        tableFiltered = tableFiltered.filter(s => (s.scores[yearCurrent] || 0) > (s.scores[yearPrev] || 0));
        tableFiltered.sort((a, b) => {
            const gapA = ((a.scores[yearCurrent] || 0) - (a.scores[yearPrev] || 0));
            const gapB = ((b.scores[yearCurrent] || 0) - (b.scores[yearPrev] || 0));
            return gapB - gapA;
        });
    }
    else if (activeCardFilter === 'ZERO') {
        tableFiltered = tableFiltered.filter(s => (s.scores[yearCurrent] || 0) === 0);
        tableFiltered.sort((a, b) => a.nama.localeCompare(b.nama));
    }
    else {
        tableFiltered.sort((a, b) => (b.scores[yearCurrent] || 0) - (a.scores[yearCurrent] || 0));
    }

    filteredDataForCSV = tableFiltered; 
    renderTable(tableFiltered);
};

function renderTable(dataList) {
    const tbody = document.getElementById('comparisonTableBody');
    if(!tbody) return;
    clearElement(tbody);

    if(dataList.length === 0) {
        const emptyTr = document.createElement('tr');
        const emptyTd = document.createElement('td');
        emptyTd.colSpan = 6;
        emptyTd.className = 'p-8 text-center text-slate-400 border-b border-slate-100';
        const box = document.createElement('div');
        box.className = 'flex flex-col items-center justify-center';
        const icon = document.createElement('i');
        icon.className = 'fas fa-folder-open text-4xl mb-3 opacity-30';
        const span = document.createElement('span');
        span.className = 'font-bold text-sm';
        span.textContent = 'TIADA REKOD SEKOLAH DALAM KATEGORI INI.';
        box.appendChild(icon);
        box.appendChild(span);
        emptyTd.appendChild(box);
        emptyTr.appendChild(emptyTd);
        tbody.appendChild(emptyTr);
        return;
    }

    const fragment = document.createDocumentFragment();
    dataList.forEach(s => {
        const sCurr = s.scores[yearCurrent] || 0;
        const sPrev = s.scores[yearPrev] || 0;
        const rowClass = sCurr === 0 ? 'bg-red-50/30' : 'bg-white';

        const tr = document.createElement('tr');
        tr.className = `${rowClass} border-b border-slate-50 hover:bg-indigo-50/50 transition group`;

        const tdKod = document.createElement('td');
        tdKod.className = 'px-6 py-3 font-mono text-xs font-bold text-slate-500 group-hover:text-indigo-600';
        tdKod.textContent = toUpperText(s.kod);

        const tdNama = document.createElement('td');
        tdNama.className = 'px-6 py-3 font-bold text-slate-700 text-xs md:text-sm';
        tdNama.appendChild(document.createTextNode(toUpperText(s.nama, '-')));

        const metaDiv = document.createElement('div');
        metaDiv.className = 'flex items-center gap-2 mt-0.5';
        const parlimenSpan = document.createElement('span');
        parlimenSpan.className = 'text-[9px] text-slate-400 uppercase tracking-wide font-semibold';
        parlimenSpan.textContent = toUpperText(s.parlimen);
        const typeSpan = document.createElement('span');
        typeSpan.className = 'text-[9px] px-1.5 py-0.5 rounded border border-slate-200 bg-slate-50 text-slate-500 font-bold';
        typeSpan.textContent = toUpperText(s.type);
        metaDiv.appendChild(parlimenSpan);
        metaDiv.appendChild(typeSpan);
        tdNama.appendChild(metaDiv);

        const tdCurr = document.createElement('td');
        tdCurr.className = 'px-6 py-3 text-center font-black text-green-600 border-x border-slate-100 text-sm';
        tdCurr.textContent = String(sCurr);

        const tdPrev = document.createElement('td');
        tdPrev.className = 'px-6 py-3 text-center font-bold text-slate-400 text-sm';
        tdPrev.textContent = String(sPrev);

        const tdTrend = document.createElement('td');
        tdTrend.className = 'px-6 py-3 text-center';
        const badge = document.createElement('span');
        
        if (sCurr === 0 && sPrev === 0) {
            badge.className = 'inline-flex items-center gap-1 bg-red-50 text-red-600 text-[10px] px-2 py-1 rounded font-bold border border-red-100';
            badge.textContent = 'SIFAR';
        } else if (sCurr === 0 && sPrev > 0) {
            badge.className = 'inline-flex items-center gap-1 bg-red-50 text-red-600 text-[10px] px-2 py-1 rounded font-bold border border-red-100';
            badge.textContent = `SIFAR ${yearCurrent}`;
        } else if (sCurr > sPrev) {
            badge.className = 'inline-flex items-center gap-1 bg-green-50 text-green-700 text-[10px] px-2 py-1 rounded font-bold border border-green-200';
            const upIcon = document.createElement('i');
            upIcon.className = 'fas fa-arrow-up';
            badge.appendChild(upIcon);
            badge.appendChild(document.createTextNode(' NAIK'));
        } else if (sCurr < sPrev) {
            badge.className = 'inline-flex items-center gap-1 bg-orange-50 text-orange-600 text-[10px] px-2 py-1 rounded font-bold border border-orange-200';
            const downIcon = document.createElement('i');
            downIcon.className = 'fas fa-arrow-down';
            badge.appendChild(downIcon);
            badge.appendChild(document.createTextNode(' TURUN'));
        } else {
            badge.className = 'inline-flex items-center gap-1 bg-slate-50 text-slate-500 text-[10px] px-2 py-1 rounded font-bold border border-slate-200';
            badge.textContent = 'KEKAL';
        }
        tdTrend.appendChild(badge);

        const tdAction = document.createElement('td');
        tdAction.className = 'px-6 py-3 text-center';
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'min-w-[44px] min-h-[44px] inline-flex items-center justify-center text-slate-400 hover:text-indigo-600 hover:bg-white p-2 rounded-full transition shadow-sm border border-transparent hover:border-slate-200';
        btn.title = 'LIHAT PERINCIAN';
        const chevronIcon = document.createElement('i');
        chevronIcon.className = 'fas fa-chevron-right';
        btn.appendChild(chevronIcon);
        btn.addEventListener('click', () => {
            window.viewSchoolDetail(s.kod);
        });
        tdAction.appendChild(btn);

        tr.appendChild(tdKod);
        tr.appendChild(tdNama);
        tr.appendChild(tdCurr);
        tr.appendChild(tdPrev);
        tr.appendChild(tdTrend);
        tr.appendChild(tdAction);
        fragment.appendChild(tr);
    });
    tbody.appendChild(fragment);
}

function renderProgramTable() {
    const tbody = document.getElementById('programTableBody');
    if(!tbody) return;

    let progArray = Object.keys(programStats).map(name => {
        return {
            name: name,
            stats: programStats[name],
            totalCurr: programStats[name][yearCurrent]?.Total || 0,
            totalPrev: programStats[name][yearPrev]?.Total || 0
        };
    });

    progArray.sort((a, b) => b.totalCurr - a.totalCurr);

    clearElement(tbody);

    if (progArray.length === 0) {
        const emptyTr = document.createElement('tr');
        const emptyTd = document.createElement('td');
        emptyTd.colSpan = 8;
        emptyTd.className = 'p-8 text-center text-slate-400';
        emptyTd.textContent = 'TIADA REKOD PROGRAM DIREKODKAN UNTUK SARINGAN INI.';
        emptyTr.appendChild(emptyTd);
        tbody.appendChild(emptyTr);
        return;
    }

    const fragment = document.createDocumentFragment();
    progArray.forEach((prog, index) => {
        const sPrev = prog.stats[yearPrev] || { SR: 0, SM: 0, Total: 0 };
        const sCurr = prog.stats[yearCurrent] || { SR: 0, SM: 0, Total: 0 };

        const rowClass = sCurr.Total === 0 ? 'bg-slate-50/70 opacity-75' : 'bg-white hover:bg-purple-50/30';
        const tr = document.createElement('tr');
        tr.className = `${rowClass} border-b border-slate-100 transition duration-200`;

        const cells = [
            { text: String(index + 1), cls: 'px-6 py-3 text-center text-xs font-bold text-slate-400' },
            { text: toUpperText(prog.name), cls: 'px-6 py-3 font-bold text-slate-700 text-xs md:text-sm leading-snug' },
            { text: String(sPrev.SR), cls: 'px-3 py-3 text-center text-xs font-medium text-slate-500 bg-slate-50/50' },
            { text: String(sPrev.SM), cls: 'px-3 py-3 text-center text-xs font-medium text-slate-500 bg-slate-50/50' },
            { text: String(sPrev.Total), cls: 'px-3 py-3 text-center text-xs font-black text-slate-600 bg-slate-100/60' },
            { text: String(sCurr.SR), cls: 'px-3 py-3 text-center text-xs font-bold text-green-600 bg-green-50/20' },
            { text: String(sCurr.SM), cls: 'px-3 py-3 text-center text-xs font-bold text-green-600 bg-green-50/20' },
            { text: String(sCurr.Total), cls: 'px-3 py-3 text-center text-sm font-black text-green-700 bg-green-50/60' }
        ];

        cells.forEach(c => {
            const td = document.createElement('td');
            td.className = c.cls;
            td.textContent = c.text;
            tr.appendChild(td);
        });

        fragment.appendChild(tr);
    });
    tbody.appendChild(fragment);
}

window.downloadCSV = function() {
    if (!filteredDataForCSV || filteredDataForCSV.length === 0) {
        Swal.fire("TIADA DATA", "SILA PILIH FILTER YANG MEMPUNYAI DATA.", "info");
        return;
    }

    let csvContent = `KOD SEKOLAH,NAMA SEKOLAH,JENIS SEKOLAH,DAERAH,PARLIMEN,SKOR ${yearCurrent},SKOR ${yearPrev},JUMLAH AKTIVITI,STATUS\n`;

    filteredDataForCSV.forEach(s => {
        const cleanNama = `"${toUpperText(s.nama).replace(/"/g, '""')}"`;
        const cleanDaerah = `"${toUpperText(s.daerah, '-').replace(/"/g, '""')}"`;
        const cleanParlimen = `"${toUpperText(s.parlimen).replace(/"/g, '""')}"`;
        const sCurr = s.scores[yearCurrent] || 0;
        const sPrev = s.scores[yearPrev] || 0;
        let status = "KEKAL";
        if (sCurr === 0 && sPrev === 0) status = "SIFAR";
        else if (sCurr === 0 && sPrev > 0) status = `SIFAR ${yearCurrent}`;
        else if(sCurr > sPrev) status = "NAIK";
        else if(sCurr < sPrev) status = "TURUN";

        csvContent += `${s.kod},${cleanNama},${s.type},${cleanDaerah},${cleanParlimen},${sCurr},${sPrev},${s.activities.length},${status}\n`;
    });

    const blob = new Blob(["\uFEFF" + csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    try {
        const link = document.createElement("a");
        link.href = url;
        const fileName = `Analisa_PPPDM_${activeJenisFilter}_${activeCardFilter}_${new Date().toISOString().slice(0,10)}.csv`;
        link.download = fileName;
        link.style.display = "none";
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
    } finally {
        setTimeout(() => {
            URL.revokeObjectURL(url);
        }, 0);
    }
}

window.viewSchoolDetail = function(kod) {
    window.switchTab('semakan');
    const school = processedSchools[kod];
    if (school) populateDetailCard(school);
}

function populateDetailCard(school) {
    activeDetailSchoolKod = school.kod;
    document.getElementById('schoolDetailCard').classList.remove('hidden');

    document.getElementById('detailKod').textContent = toUpperText(school.kod);
    document.getElementById('detailNama').textContent = toUpperText(school.nama);
    document.getElementById('txtParlimen').textContent = toUpperText(school.parlimen);

    document.getElementById('scoreCurr').textContent = String(school.scores[yearCurrent] || 0);
    document.getElementById('scorePrev').textContent = String(school.scores[yearPrev] || 0);

    const list = document.getElementById('activityList');
    clearElement(list);

    const sortedActs = [...school.activities].sort((a, b) => b.tahun - a.tahun);

    if (sortedActs.length === 0) {
        const emptyBox = document.createElement('div');
        emptyBox.className = 'p-6 bg-red-50 border border-red-100 border-dashed rounded-xl text-center text-red-400 text-xs font-bold italic';
        const warnIcon = document.createElement('i');
        warnIcon.className = 'fas fa-exclamation-circle mb-2 text-lg block';
        emptyBox.appendChild(warnIcon);
        emptyBox.appendChild(document.createTextNode('SEKOLAH INI BELUM PERNAH MENYERTAI SEBARANG PROGRAM.'));
        list.appendChild(emptyBox);
    } else {
        const fragment = document.createDocumentFragment();
        sortedActs.forEach(act => {
            const isCurrent = act.tahun === yearCurrent;
            const yearClass = isCurrent
                ? 'bg-green-600 text-white border-green-600'
                : 'bg-slate-200 text-slate-600 border-slate-300';

            const itemDiv = document.createElement('div');
            itemDiv.className = 'flex items-start gap-3 p-3 rounded-lg border border-slate-100 bg-white shadow-sm hover:shadow-md transition mb-2';
            const yearSpan = document.createElement('span');
            yearSpan.className = `${yearClass} text-[10px] font-bold px-2 py-1 rounded shadow-sm border mt-0.5 min-w-[50px] text-center`;
            yearSpan.textContent = String(act.tahun || '-');
            const progSpan = document.createElement('span');
            progSpan.className = 'text-xs font-semibold text-slate-700 leading-snug';
            progSpan.textContent = toUpperText(act.program);
            itemDiv.appendChild(yearSpan);
            itemDiv.appendChild(progSpan);
            fragment.appendChild(itemDiv);
        });
        list.appendChild(fragment);
    }
}

window.closeDetail = function() {
    activeDetailSchoolKod = null;
    document.getElementById('schoolDetailCard').classList.add('hidden');
}

window.handleSearch = function(query) {
    const resultBox = document.getElementById('searchResults');
    const searchInput = document.getElementById('searchBoxDetail');
    const q = toUpperText(query);
    if (searchInput && searchInput.value !== q) {
        searchInput.value = q;
    }
    if (q.length < 3) {
        resultBox.classList.add('hidden');
        return;
    }

    const matches = globalData.filter(s => s.nama.toUpperCase().includes(q) || s.kod.toUpperCase().includes(q)).slice(0, 6);

    clearElement(resultBox);
    if (matches.length > 0) {
        resultBox.classList.remove('hidden');
        const fragment = document.createDocumentFragment();
        matches.forEach(s => {
            const div = document.createElement('div');
            div.className = 'min-h-[44px] p-3 hover:bg-blue-50 cursor-pointer transition flex justify-between items-center border-b border-slate-50 last:border-0';
            const infoWrap = document.createElement('div');
            const nameDiv = document.createElement('div');
            nameDiv.className = 'font-bold text-xs text-slate-800';
            nameDiv.textContent = toUpperText(s.nama);
            const kodDiv = document.createElement('div');
            kodDiv.className = 'text-[9px] text-slate-400 font-mono font-bold';
            kodDiv.textContent = toUpperText(s.kod);
            infoWrap.appendChild(nameDiv);
            infoWrap.appendChild(kodDiv);
            const arrowIcon = document.createElement('i');
            arrowIcon.className = 'fas fa-chevron-right text-slate-300 text-xs';
            div.appendChild(infoWrap);
            div.appendChild(arrowIcon);
            div.onclick = () => {
                populateDetailCard(s);
                resultBox.classList.add('hidden');
                document.getElementById('searchBoxDetail').value = '';
            };
            fragment.appendChild(div);
        });
        resultBox.appendChild(fragment);
    } else {
        resultBox.classList.add('hidden');
    }
}

// TAB SYSTEM 
window.switchTab = function(view) {
    // 1. Reset class untuk semua butang tab
    document.querySelectorAll('.tab-btn').forEach(b => {
        b.classList.remove('active');
    });
    
    // 2. Aktifkan butang yang ditekan
    const activeBtn = document.getElementById(`btn-${view}`);
    if (activeBtn) activeBtn.classList.add('active');

    // 3. Sembunyikan semua section
    document.getElementById('view-analisa').classList.add('hidden');
    document.getElementById('view-semakan').classList.add('hidden');
    document.getElementById('view-program').classList.add('hidden');
    
    const activeView = document.getElementById(`view-${view}`);
    if (activeView) activeView.classList.remove('hidden');
}

function isPppdmAdminUser() {
    const role = localStorage.getItem(APP_CONFIG.SESSION.USER_ROLE) || '';
    return ADMIN_ROLES.includes(role);
}

function getCurrentAdminIdentifier() {
    return (
        localStorage.getItem(APP_CONFIG.SESSION.USER_ID) ||
        localStorage.getItem(APP_CONFIG.SESSION.USER_KOD) ||
        'ADMIN_PPPDM'
    );
}

function initAdminPppdmAccess() {
    const toolbar = document.getElementById('adminPppdmToolbar');
    if (!toolbar) return;
    if (isPppdmAdminUser()) {
        toolbar.classList.remove('hidden');
        const lblYear = document.getElementById('lblAdminPppdmYear');
        if (lblYear) lblYear.textContent = String(yearCurrent);
    } else {
        toolbar.classList.add('hidden');
    }
}

async function loadPppdmPrograms() {
    if (!db) return [];
    const { data, error } = await db
        .from('smpid_pppdm_program')
        .select('id, kod_program, nama_program, kategori, status_aktif')
        .order('id', { ascending: false });

    if (error) {
        throw error;
    }
    pppdmProgramsList = Array.isArray(data) ? data : [];
    renderAdminProgramTable();
    populateProgramSelectDropdown();
    return pppdmProgramsList;
}

function renderAdminProgramTable() {
    const tbody = document.getElementById('tbodySenaraiProgramAdmin');
    const countBadge = document.getElementById('countProgramBerdaftar');
    if (countBadge) {
        countBadge.textContent = `${pppdmProgramsList.length} PROGRAM`;
    }
    if (!tbody) return;
    clearElement(tbody);

    if (pppdmProgramsList.length === 0) {
        const tr = document.createElement('tr');
        const td = document.createElement('td');
        td.colSpan = 2;
        td.className = 'p-6 text-center text-slate-400 italic';
        td.textContent = 'TIADA PERTANDINGAN DIDAFTARKAN LAGI.';
        tr.appendChild(td);
        tbody.appendChild(tr);
        return;
    }

    const fragment = document.createDocumentFragment();
    pppdmProgramsList.forEach(prog => {
        const tr = document.createElement('tr');
        tr.className = 'hover:bg-slate-50 transition';

        const tdNama = document.createElement('td');
        tdNama.className = 'px-4 py-2.5 font-semibold text-slate-700';
        tdNama.textContent = toUpperText(prog.nama_program);

        const tdStatus = document.createElement('td');
        tdStatus.className = 'px-4 py-2.5 text-center';
        const btnStatus = document.createElement('button');
        btnStatus.type = 'button';
        const isActive = prog.status_aktif !== false;
        btnStatus.className = isActive
            ? 'min-h-[32px] px-2.5 py-1 rounded-full bg-emerald-100 text-emerald-700 border border-emerald-200 text-[10px] font-black uppercase hover:bg-emerald-200 transition'
            : 'min-h-[32px] px-2.5 py-1 rounded-full bg-slate-100 text-slate-500 border border-slate-200 text-[10px] font-black uppercase hover:bg-slate-200 transition';
        btnStatus.textContent = isActive ? 'AKTIF' : 'TIDAK AKTIF';
        btnStatus.title = 'KLIK UNTUK TUKAR STATUS AKTIF';
        btnStatus.addEventListener('click', () => {
            toggleProgramStatusPppdm(prog);
        });
        tdStatus.appendChild(btnStatus);

        tr.appendChild(tdNama);
        tr.appendChild(tdStatus);
        fragment.appendChild(tr);
    });
    tbody.appendChild(fragment);
}

function populateProgramSelectDropdown() {
    const select = document.getElementById('selectProgramPenyertaanPppdm');
    if (!select) return;
    const prevVal = select.value;
    clearElement(select);

    const fragment = document.createDocumentFragment();
    const defaultOpt = document.createElement('option');
    defaultOpt.value = '';
    defaultOpt.textContent = '-- PILIH PERTANDINGAN --';
    fragment.appendChild(defaultOpt);

    const activePrograms = pppdmProgramsList.filter(p => p.status_aktif !== false);
    activePrograms.forEach(prog => {
        const opt = document.createElement('option');
        opt.value = String(prog.id);
        opt.textContent = toUpperText(prog.nama_program);
        fragment.appendChild(opt);
    });
    select.appendChild(fragment);

    if (prevVal && activePrograms.some(p => String(p.id) === prevVal)) {
        select.value = prevVal;
    }
}

window.openModalPppdmProgram = async function() {
    if (!isPppdmAdminUser()) return;
    const modal = document.getElementById('modalPppdmProgram');
    if (!modal) return;
    modal.classList.remove('hidden');
    try {
        await loadPppdmPrograms();
    } catch {
        Swal.fire('RALAT', 'GAGAL MEMUATKAN SENARAI PERTANDINGAN.', 'error');
    }
};

window.closeModalPppdmProgram = function() {
    const modal = document.getElementById('modalPppdmProgram');
    if (modal) modal.classList.add('hidden');
};

async function upsertProgramWithFallback(payload) {
    const directRes = await db
        .from('smpid_pppdm_program')
        .upsert(payload, { onConflict: 'kod_program' });

    if (!directRes.error) {
        return;
    }

    const rpcRes = await db.rpc('nadim_upsert_batch', {
        p_table: 'smpid_pppdm_program',
        p_rows: [payload],
        p_conflict_column: 'kod_program',
        p_admin_email: getCurrentAdminIdentifier()
    });

    if (rpcRes.error) {
        throw directRes.error;
    }
}

function generateAutoProgramCode() {
    const stamp = Date.now().toString(36).toUpperCase();
    const rand = Math.random().toString(36).substring(2, 6).toUpperCase();
    return `PPPDM_${yearCurrent}_${stamp}_${rand}`;
}

window.simpanProgramPppdm = async function() {
    if (!isPppdmAdminUser() || programSubmitBusy) return;

    const namaInput = document.getElementById('inputNamaProgramPppdm');
    const aktifInput = document.getElementById('inputStatusAktifProgramPppdm');
    const btn = document.getElementById('btnSimpanProgramPppdm');

    const namaProgram = namaInput ? namaInput.value.trim().toUpperCase() : '';
    const statusAktif = aktifInput ? Boolean(aktifInput.checked) : true;

    if (!namaProgram) {
        Swal.fire('MAKLUMAT TIDAK LENGKAP', 'SILA ISI NAMA PERTANDINGAN ATAU PROGRAM.', 'warning');
        return;
    }

    const isDuplicateName = pppdmProgramsList.some(
        p => String(p.nama_program || '').trim().toUpperCase() === namaProgram
    );
    if (isDuplicateName) {
        Swal.fire('PERTANDINGAN SUDAH WUJUD', 'NAMA PERTANDINGAN INI TELAH DIDAFTARKAN DALAM SENARAI.', 'warning');
        return;
    }

    programSubmitBusy = true;
    if (btn) btn.disabled = true;

    try {
        await upsertProgramWithFallback({
            kod_program: generateAutoProgramCode(),
            nama_program: namaProgram,
            kategori: 'DIGITAL',
            status_aktif: statusAktif
        });

        const form = document.getElementById('formPppdmProgram');
        if (form) form.reset();
        if (aktifInput) aktifInput.checked = true;

        await loadPppdmPrograms();
        await fetchData();

        Swal.fire({
            icon: 'success',
            title: 'PERTANDINGAN DISIMPAN',
            text: `${namaProgram} TELAH BERJAYA DIDAFTARKAN.`,
            timer: 1600,
            showConfirmButton: false
        });
    } catch (err) {
        Swal.fire('RALAT SIMPANAN', toUpperText(err && err.message, 'GAGAL MENYIMPAN PERTANDINGAN BAHARU.'), 'error');
    } finally {
        programSubmitBusy = false;
        if (btn) btn.disabled = false;
    }
};

async function toggleProgramStatusPppdm(prog) {
    if (!isPppdmAdminUser() || programSubmitBusy || !prog) return;
    programSubmitBusy = true;
    try {
        await upsertProgramWithFallback({
            kod_program: prog.kod_program,
            nama_program: prog.nama_program,
            kategori: 'DIGITAL',
            status_aktif: prog.status_aktif === false
        });
        await loadPppdmPrograms();
    } catch (err) {
        Swal.fire('RALAT', toUpperText(err && err.message, 'GAGAL MENGEMAS KINI STATUS PROGRAM.'), 'error');
    } finally {
        programSubmitBusy = false;
    }
}

function populateTahunPenyertaanDropdown() {
    const select = document.getElementById('selectTahunPenyertaanPppdm');
    if (!select) return;
    const calYear = new Date().getFullYear();
    const yearOptions = [calYear + 1, calYear, calYear - 1, calYear - 2];
    clearElement(select);

    const fragment = document.createDocumentFragment();
    yearOptions.forEach(yr => {
        const opt = document.createElement('option');
        opt.value = String(yr);
        opt.textContent = yr === calYear ? `${yr} (TAHUN SEMASA)` : String(yr);
        fragment.appendChild(opt);
    });
    select.appendChild(fragment);
    select.value = String(calYear);
}

async function syncExistingChecklistSelection() {
    const programIdVal = document.getElementById('selectProgramPenyertaanPppdm')?.value || '';
    const tahunVal = parseInt(document.getElementById('selectTahunPenyertaanPppdm')?.value || String(yearCurrent), 10);

    selectedBulkSchoolCodes = new Set();

    if (db && programIdVal && !Number.isNaN(tahunVal)) {
        const { data, error } = await db
            .from('smpid_pppdm_penyertaan')
            .select('kod_sekolah, penyertaan')
            .eq('program_id', parseInt(programIdVal, 10))
            .eq('tahun', tahunVal)
            .eq('penyertaan', true);

        if (!error && Array.isArray(data)) {
            data.forEach(row => {
                if (row && row.kod_sekolah) {
                    selectedBulkSchoolCodes.add(row.kod_sekolah);
                }
            });
        }
    }

    window.renderBulkSchoolChecklist();
}

function populateBulkDaerahFilter() {
    const select = document.getElementById('filterDaerahBulkPppdm');
    if (!select) return;

    const userRole = localStorage.getItem(APP_CONFIG.SESSION.USER_ROLE);
    if (['SUPER_ADMIN', 'JPNMEL'].includes(userRole)) {
        select.classList.remove('hidden');
        clearElement(select);
        const fragment = document.createDocumentFragment();
        const defaultOpt = document.createElement('option');
        defaultOpt.value = 'ALL';
        defaultOpt.textContent = 'SEMUA DAERAH';
        fragment.appendChild(defaultOpt);

        if (APP_CONFIG.PPD_MAPPING) {
            const uniqueDaerahs = [...new Set(Object.values(APP_CONFIG.PPD_MAPPING))].sort();
            uniqueDaerahs.forEach(d => {
                const opt = document.createElement('option');
                opt.value = d;
                opt.textContent = d;
                fragment.appendChild(opt);
            });
        }
        select.appendChild(fragment);
    } else {
        select.classList.add('hidden');
    }
}

window.openModalPppdmPenyertaan = async function() {
    if (!isPppdmAdminUser()) return;
    const modal = document.getElementById('modalPppdmPenyertaan');
    if (!modal) return;
    modal.classList.remove('hidden');

    populateBulkDaerahFilter();
    populateTahunPenyertaanDropdown();
    window.switchPppdmBulkMode('checklist');

    try {
        await loadPppdmPrograms();
        await syncExistingChecklistSelection();
    } catch {
        Swal.fire('Ralat', 'Gagal menyediakan borang penyertaan pukal.', 'error');
    }
};

window.closeModalPppdmPenyertaan = function() {
    const modal = document.getElementById('modalPppdmPenyertaan');
    if (modal) modal.classList.add('hidden');
};

window.switchPppdmBulkMode = function(mode) {
    const btnChecklist = document.getElementById('btnModePppdmChecklist');
    const btnCsv = document.getElementById('btnModePppdmCsv');
    const panelChecklist = document.getElementById('panelPppdmBulkChecklist');
    const panelCsv = document.getElementById('panelPppdmBulkCsv');

    if (!btnChecklist || !btnCsv || !panelChecklist || !panelCsv) return;

    const activeCls = 'flex-1 min-h-[44px] px-4 py-2 rounded-lg text-xs font-black bg-white text-emerald-700 shadow-sm transition';
    const inactiveCls = 'flex-1 min-h-[44px] px-4 py-2 rounded-lg text-xs font-bold text-slate-500 hover:text-emerald-700 transition';

    if (mode === 'csv') {
        btnCsv.className = activeCls;
        btnChecklist.className = inactiveCls;
        panelChecklist.classList.add('hidden');
        panelCsv.classList.remove('hidden');
    } else {
        btnChecklist.className = activeCls;
        btnCsv.className = inactiveCls;
        panelCsv.classList.add('hidden');
        panelChecklist.classList.remove('hidden');
        window.renderBulkSchoolChecklist();
    }
};

function getFilteredBulkSchools() {
    const keyword = (document.getElementById('searchSekolahBulkPppdm')?.value || '').trim().toUpperCase();
    const daerahFilter = document.getElementById('filterDaerahBulkPppdm')?.value || 'ALL';
    const jenisFilter = document.getElementById('filterJenisBulkPppdm')?.value || 'ALL';

    return validSchoolsList.filter(s => {
        if (daerahFilter !== 'ALL' && getSchoolDaerah(s.kod_sekolah) !== daerahFilter) {
            return false;
        }
        const sType = getSchoolType(s.kod_sekolah);
        if (jenisFilter !== 'ALL' && sType !== jenisFilter) {
            return false;
        }
        if (keyword) {
            const target = `${s.kod_sekolah} ${s.nama_sekolah || ''}`.toUpperCase();
            if (!target.includes(keyword)) {
                return false;
            }
        }
        return true;
    });
}

function updateSelectedBulkCount() {
    const countEl = document.getElementById('countSelectedBulkSchools');
    if (countEl) {
        countEl.textContent = String(selectedBulkSchoolCodes.size);
    }
}

window.renderBulkSchoolChecklist = function() {
    const grid = document.getElementById('bulkSchoolChecklistGrid');
    if (!grid) return;
    clearElement(grid);
    updateSelectedBulkCount();

    const filtered = getFilteredBulkSchools();
    if (filtered.length === 0) {
        const emptyDiv = document.createElement('div');
        emptyDiv.className = 'col-span-full py-8 text-center text-xs text-slate-400 italic';
        emptyDiv.textContent = 'TIADA SEKOLAH SEPADAN DENGAN CARIAN SEMASA.';
        grid.appendChild(emptyDiv);
        return;
    }

    const fragment = document.createDocumentFragment();
    filtered.forEach(s => {
        const isChecked = selectedBulkSchoolCodes.has(s.kod_sekolah);
        const label = document.createElement('label');
        label.className = `min-h-[44px] flex items-center gap-3 p-2.5 rounded-xl border cursor-pointer transition ${
            isChecked ? 'bg-emerald-50 border-emerald-400 shadow-sm' : 'bg-white border-slate-200 hover:border-emerald-300'
        }`;

        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.className = 'w-4 h-4 accent-emerald-600 rounded cursor-pointer shrink-0';
        cb.checked = isChecked;
        cb.addEventListener('change', () => {
            if (cb.checked) {
                selectedBulkSchoolCodes.add(s.kod_sekolah);
                label.className = 'min-h-[44px] flex items-center gap-3 p-2.5 rounded-xl border cursor-pointer transition bg-emerald-50 border-emerald-400 shadow-sm';
            } else {
                selectedBulkSchoolCodes.delete(s.kod_sekolah);
                label.className = 'min-h-[44px] flex items-center gap-3 p-2.5 rounded-xl border cursor-pointer transition bg-white border-slate-200 hover:border-emerald-300';
            }
            updateSelectedBulkCount();
        });

        const infoDiv = document.createElement('div');
        infoDiv.className = 'min-w-0 flex-1';

        const nameDiv = document.createElement('div');
        nameDiv.className = 'text-xs font-bold text-slate-800 truncate';
        nameDiv.title = toUpperText(s.nama_sekolah, s.kod_sekolah);
        nameDiv.textContent = toUpperText(s.nama_sekolah, s.kod_sekolah);

        const metaDiv = document.createElement('div');
        metaDiv.className = 'text-[10px] font-mono text-slate-400 font-bold';
        metaDiv.textContent = `${toUpperText(s.kod_sekolah)} • ${toUpperText(getSchoolType(s.kod_sekolah))}`;

        infoDiv.appendChild(nameDiv);
        infoDiv.appendChild(metaDiv);
        label.appendChild(cb);
        label.appendChild(infoDiv);
        fragment.appendChild(label);
    });

    grid.appendChild(fragment);
};

window.toggleSelectVisibleBulkSchools = function() {
    const visible = getFilteredBulkSchools();
    if (visible.length === 0) return;
    const allVisibleSelected = visible.every(s => selectedBulkSchoolCodes.has(s.kod_sekolah));
    if (allVisibleSelected) {
        visible.forEach(s => selectedBulkSchoolCodes.delete(s.kod_sekolah));
    } else {
        visible.forEach(s => selectedBulkSchoolCodes.add(s.kod_sekolah));
    }
    window.renderBulkSchoolChecklist();
};

window.simpanPenyertaanChecklistPukal = async function() {
    if (!isPppdmAdminUser() || penyertaanSubmitBusy) return;

    const programIdVal = document.getElementById('selectProgramPenyertaanPppdm')?.value || '';
    const tahunVal = parseInt(document.getElementById('selectTahunPenyertaanPppdm')?.value || '', 10);
    const btn = document.getElementById('btnSimpanBulkChecklist');

    if (!programIdVal || Number.isNaN(tahunVal)) {
        Swal.fire('MAKLUMAT TIDAK LENGKAP', 'SILA PILIH TAHUN DAN PERTANDINGAN TERLEBIH DAHULU.', 'warning');
        return;
    }

    if (selectedBulkSchoolCodes.size === 0) {
        Swal.fire('TIADA SEKOLAH DIPILIH', 'SILA TANDAKAN SEKURANG-KURANGNYA SATU SEKOLAH.', 'warning');
        return;
    }

    const programId = parseInt(programIdVal, 10);
    const payloadRows = Array.from(selectedBulkSchoolCodes).map(kodSekolah => ({
        kod_sekolah: kodSekolah,
        program_id: programId,
        tahun: tahunVal,
        penyertaan: true
    }));

    penyertaanSubmitBusy = true;
    if (btn) btn.disabled = true;

    try {
        const { error } = await db
            .from('smpid_pppdm_penyertaan')
            .upsert(payloadRows, { onConflict: 'kod_sekolah,program_id,tahun' });

        if (error) throw error;

        await fetchData();
        window.closeModalPppdmPenyertaan();

        Swal.fire({
            icon: 'success',
            title: 'PENYERTAAN DISIMPAN',
            text: `${payloadRows.length} REKOD PENYERTAAN TAHUN ${tahunVal} TELAH BERJAYA DIKEMAS KINI.`,
            timer: 1800,
            showConfirmButton: false
        });
    } catch (err) {
        Swal.fire('RALAT SIMPANAN PUKAL', toUpperText(err && err.message, 'GAGAL MENYIMPAN PENYERTAAN PUKAL.'), 'error');
    } finally {
        penyertaanSubmitBusy = false;
        if (btn) btn.disabled = false;
    }
};

window.muatTurunTemplatPppdmCSV = function() {
    const selectedProgId = document.getElementById('selectProgramPenyertaanPppdm')?.value || '';
    const selectedProg = pppdmProgramsList.find(p => String(p.id) === selectedProgId);
    const sampleNamaProgram = selectedProg ? selectedProg.nama_program : 'PERTANDINGAN INOVASI DIGITAL 2026';
    const escapedProg = `"${sampleNamaProgram.replace(/"/g, '""')}"`;
    const sampleTahun = document.getElementById('selectTahunPenyertaanPppdm')?.value || String(yearCurrent);
    const sampleSchool = validSchoolsList[0]?.kod_sekolah || 'MBA0001';

    const csvContent =
        'kod_sekolah,nama_program,tahun,penyertaan\n' +
        `${sampleSchool},${escapedProg},${sampleTahun},TRUE\n`;

    const blob = new Blob(['\uFEFF' + csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    try {
        const link = document.createElement('a');
        link.href = url;
        link.download = `Templat_Penyertaan_PPPDM_${sampleTahun}.csv`;
        link.style.display = 'none';
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
    } finally {
        setTimeout(() => {
            URL.revokeObjectURL(url);
        }, 0);
    }
};

window.pratontonCsvPenyertaanPppdm = function(inputEl) {
    const file = inputEl && inputEl.files ? inputEl.files[0] : null;
    const previewWrapper = document.getElementById('pppdmCsvPreviewWrapper');
    const countValidEl = document.getElementById('countCsvValidRows');
    parsedCsvValidRows = [];

    if (!file) {
        if (previewWrapper) previewWrapper.classList.add('hidden');
        return;
    }

    if (typeof window.Papa === 'undefined') {
        Swal.fire('Ralat', 'Pustaka penghurai CSV belum dimuatkan. Sila muat semula halaman.', 'error');
        return;
    }

    const fallbackProgId = document.getElementById('selectProgramPenyertaanPppdm')?.value || '';
    const fallbackTahun = parseInt(document.getElementById('selectTahunPenyertaanPppdm')?.value || String(yearCurrent), 10);

    const validSchoolMap = new Map(validSchoolsList.map(s => [s.kod_sekolah.toUpperCase(), s.nama_sekolah || s.kod_sekolah]));
    const programByNameMap = new Map(pppdmProgramsList.map(p => [String(p.nama_program || '').trim().toUpperCase(), p]));
    const programByCodeMap = new Map(pppdmProgramsList.map(p => [p.kod_program.toUpperCase(), p]));
    const programByIdMap = new Map(pppdmProgramsList.map(p => [String(p.id), p]));

    window.Papa.parse(file, {
        header: true,
        skipEmptyLines: true,
        complete: results => {
            const previewList = [];
            const dedupMap = new Map();

            (results.data || []).forEach(rawRow => {
                const normalized = {};
                Object.keys(rawRow || {}).forEach(k => {
                    normalized[k.trim().toLowerCase()] = String(rawRow[k] ?? '').trim();
                });

                const kodSekolah = (normalized.kod_sekolah || '').toUpperCase();
                const namaProgramCsv = (normalized.nama_program || '').toUpperCase();
                const kodProgramCsv = (normalized.kod_program || '').toUpperCase();
                const tahunCsv = normalized.tahun ? parseInt(normalized.tahun, 10) : fallbackTahun;
                const rawPenyertaan = (normalized.penyertaan || 'TRUE').toUpperCase();
                const penyertaanBool = !['FALSE', '0', 'TIDAK', 'NO'].includes(rawPenyertaan);

                let progObj = null;
                if (namaProgramCsv && programByNameMap.has(namaProgramCsv)) {
                    progObj = programByNameMap.get(namaProgramCsv);
                } else if (kodProgramCsv && programByCodeMap.has(kodProgramCsv)) {
                    progObj = programByCodeMap.get(kodProgramCsv);
                } else if (!namaProgramCsv && !kodProgramCsv && fallbackProgId && programByIdMap.has(fallbackProgId)) {
                    progObj = programByIdMap.get(fallbackProgId);
                }

                const isSchoolValid = validSchoolMap.has(kodSekolah);
                const isProgValid = Boolean(progObj);
                const isYearValid = !Number.isNaN(tahunCsv) && tahunCsv >= 2020 && tahunCsv <= 2100;
                const isValid = isSchoolValid && isProgValid && isYearValid;

                let statusMsg = 'SAH';
                if (!isSchoolValid) statusMsg = 'KOD SEKOLAH TIDAK SAH';
                else if (!isProgValid) statusMsg = 'NAMA PROGRAM TIDAK SAH';
                else if (!isYearValid) statusMsg = 'TAHUN TIDAK SAH';

                if (isValid) {
                    const rowObj = {
                        kod_sekolah: kodSekolah,
                        program_id: progObj.id,
                        tahun: tahunCsv,
                        penyertaan: penyertaanBool
                    };
                    dedupMap.set(`${kodSekolah}|${progObj.id}|${tahunCsv}`, rowObj);
                }

                previewList.push({
                    kod_sekolah: kodSekolah || '-',
                    nama_sekolah: isSchoolValid ? validSchoolMap.get(kodSekolah) : '-',
                    nama_program: progObj ? progObj.nama_program : (namaProgramCsv || kodProgramCsv || '-'),
                    tahun: isYearValid ? tahunCsv : '-',
                    isValid,
                    statusMsg
                });
            });

            parsedCsvValidRows = Array.from(dedupMap.values());
            if (countValidEl) countValidEl.textContent = String(parsedCsvValidRows.length);
            if (previewWrapper) previewWrapper.classList.remove('hidden');
            renderCsvPreviewTable(previewList);
        },
        error: () => {
            Swal.fire('Ralat CSV', 'Fail CSV tidak dapat dibaca.', 'error');
        }
    });
};

function renderCsvPreviewTable(rows) {
    const tbody = document.getElementById('tbodyPppdmCsvPreview');
    if (!tbody) return;
    clearElement(tbody);

    const fragment = document.createDocumentFragment();
    rows.slice(0, 100).forEach(r => {
        const tr = document.createElement('tr');
        tr.className = r.isValid ? 'bg-white' : 'bg-red-50/70';

        const tdKod = document.createElement('td');
        tdKod.className = 'px-3 py-2 font-mono font-bold text-slate-700';
        tdKod.textContent = toUpperText(r.kod_sekolah);

        const tdNama = document.createElement('td');
        tdNama.className = 'px-3 py-2 font-semibold text-slate-700';
        tdNama.textContent = toUpperText(r.nama_sekolah);

        const tdProg = document.createElement('td');
        tdProg.className = 'px-3 py-2 text-slate-600';
        tdProg.textContent = toUpperText(r.nama_program);

        const tdTahun = document.createElement('td');
        tdTahun.className = 'px-3 py-2 text-center font-bold';
        tdTahun.textContent = String(r.tahun);

        const tdStatus = document.createElement('td');
        tdStatus.className = 'px-3 py-2 text-center';
        const badge = document.createElement('span');
        badge.className = r.isValid
            ? 'px-2 py-0.5 rounded bg-emerald-100 text-emerald-700 text-[10px] font-black'
            : 'px-2 py-0.5 rounded bg-red-100 text-red-700 text-[10px] font-black';
        badge.textContent = toUpperText(r.statusMsg);
        tdStatus.appendChild(badge);

        tr.appendChild(tdKod);
        tr.appendChild(tdNama);
        tr.appendChild(tdProg);
        tr.appendChild(tdTahun);
        tr.appendChild(tdStatus);
        fragment.appendChild(tr);
    });
    tbody.appendChild(fragment);
}

window.simpanPenyertaanCsvPukal = async function() {
    if (!isPppdmAdminUser() || penyertaanSubmitBusy) return;
    if (parsedCsvValidRows.length === 0) {
        Swal.fire('TIADA REKOD SAH', 'SILA MUAT NAIK FAIL CSV YANG MEMPUNYAI REKOD SAH.', 'warning');
        return;
    }

    const btn = document.getElementById('btnSimpanBulkCsv');
    penyertaanSubmitBusy = true;
    if (btn) btn.disabled = true;

    try {
        const { error } = await db
            .from('smpid_pppdm_penyertaan')
            .upsert(parsedCsvValidRows, { onConflict: 'kod_sekolah,program_id,tahun' });

        if (error) throw error;

        const totalImported = parsedCsvValidRows.length;
        parsedCsvValidRows = [];
        const fileInput = document.getElementById('pppdmCsvFileInput');
        if (fileInput) fileInput.value = '';
        const previewWrapper = document.getElementById('pppdmCsvPreviewWrapper');
        if (previewWrapper) previewWrapper.classList.add('hidden');

        await fetchData();
        window.closeModalPppdmPenyertaan();

        Swal.fire({
            icon: 'success',
            title: 'IMPORT PUKAL BERJAYA',
            text: `${totalImported} REKOD PENYERTAAN TELAH BERJAYA DIIMPORT KE PANGKALAN DATA.`,
            timer: 1800,
            showConfirmButton: false
        });
    } catch (err) {
        Swal.fire('RALAT IMPORT CSV', toUpperText(err && err.message, 'GAGAL MENGIMPORT DATA CSV.'), 'error');
    } finally {
        penyertaanSubmitBusy = false;
        if (btn) btn.disabled = false;
    }
};