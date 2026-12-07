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
let yearCurrent = new Date().getFullYear();
let yearPrev = yearCurrent - 1;

function clearElement(el) {
    if (!el) return;
    while (el.firstChild) {
        el.removeChild(el.firstChild);
    }
}

document.addEventListener('DOMContentLoaded', async () => {
    await envReady;
    db = (await initDatabaseClient()) || getDatabaseClient();
    if (!db) {
        Swal.fire("Ralat Sistem", "Gagal menyambung ke pangkalan data. Sila muat semula.", "error");
        return;
    }
    await fetchData();
});

// FUNGSI BANTUAN: BINA PETA JENIS & DAERAH SEKOLAH
function buildSchoolMetadataMap(sekolahData) {
    schoolTypeMap = {};
    schoolDaerahMap = {};
    const srTypes = ['SK', 'SJKC', 'SJKT', 'SR SABK'];
    const smTypes = ['SMK', 'SBP', 'SM SABK', 'KV'];

    sekolahData.forEach(s => {
        schoolDaerahMap[s.kod_sekolah] = s.daerah || 'TIADA REKOD';
        
        if (!s.jenis_sekolah) {
            schoolTypeMap[s.kod_sekolah] = 'LAIN';
            return;
        }
        
        const jenis = s.jenis_sekolah.toUpperCase().trim();
        if (srTypes.includes(jenis)) {
            schoolTypeMap[s.kod_sekolah] = 'SR';
        } else if (smTypes.includes(jenis)) {
            schoolTypeMap[s.kod_sekolah] = 'SM';
        } else {
            schoolTypeMap[s.kod_sekolah] = 'LAIN';
        }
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
            db.from('smpid_sekolah_data').select('kod_sekolah, jenis_sekolah, daerah')
        ]);

        if (resAnalisa.error) throw resAnalisa.error;
        if (resSekolah.error) throw resSekolah.error;

        let sekolahDataRaw = resSekolah.data;
        let analisaDataRaw = resAnalisa.data;

        // --- RBAC FILTERING (SUNTIKAN DAERAH) ---
        const userRole = localStorage.getItem(APP_CONFIG.SESSION.USER_ROLE);
        const userKod = localStorage.getItem(APP_CONFIG.SESSION.USER_KOD);

        if (['ADMIN', 'PPD_UNIT'].includes(userRole) && userKod && APP_CONFIG.PPD_MAPPING && APP_CONFIG.PPD_MAPPING[userKod]) {
            const daerahDibenarkan = APP_CONFIG.PPD_MAPPING[userKod];
            
            sekolahDataRaw = sekolahDataRaw.filter(s => s.daerah === daerahDibenarkan || s.kod_sekolah === userKod);
            const validSchoolCodes = sekolahDataRaw.map(s => s.kod_sekolah);
            analisaDataRaw = analisaDataRaw.filter(a => validSchoolCodes.includes(a.kod_sekolah));
        }
        // ----------------------------------------

        // Siapkan kamus memori jenis dan daerah sekolah sebelum proses data
        buildSchoolMetadataMap(sekolahDataRaw);
        
        const data = analisaDataRaw;

        const years = [...new Set(data.map(d => d.tahun))].filter(y => y).sort((a,b) => b - a);
        if (years.length > 0) yearCurrent = years[0];
        if (years.length > 1) yearPrev = years[1];

        updateYearLabels();
        processData(data);
        populateDaerahFilter();
        
        applyFilters(); 

    } catch {
        const tableBody = document.getElementById('comparisonTableBody');
        if (tableBody) {
            clearElement(tableBody);
            const tr = document.createElement('tr');
            const td = document.createElement('td');
            td.colSpan = 6;
            td.className = 'p-8 text-center text-red-500 font-bold';
            td.textContent = 'Ralat memuatkan data. Sila semak sambungan internet.';
            tr.appendChild(td);
            tableBody.appendChild(tr);
        }
    }
}

function updateYearLabels() {
    const ids = {
        'header-year-curr': `${yearCurrent} (Terkini)`,
        'header-year-prev': `${yearPrev} (Terdahulu)`,
        'label-year-curr': `Aktif ${yearCurrent}`,
        'detail-lbl-curr': `Tahun ${yearCurrent}`,
        'detail-lbl-prev': `Tahun ${yearPrev}`,
        'header-prog-curr': `Tahun ${yearCurrent}`,
        'header-prog-prev': `Tahun ${yearPrev}`
    };

    for (const [id, text] of Object.entries(ids)) {
        const el = document.getElementById(id);
        if(el) el.innerText = text;
    }
}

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
                kod: row.kod_sekolah,
                nama: row.nama_sekolah,
                parlimen: row.parlimen || "LAIN-LAIN",
                type: sType, 
                daerah: sDaerah,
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
                program: row.nama_program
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
                opt.textContent = d;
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
        opt.textContent = p;
        fragment.appendChild(opt);
    });
    select.appendChild(fragment);
}

// 3. RENDER KPI SECARA DINAMIK
function updateKPICards(dataList) {
    const totalSchools = dataList.length; 
    const allSr = dataList.filter(s => s.type === 'SR').length;
    const allSm = dataList.filter(s => s.type === 'SM').length;

    const activeSchoolsList = dataList.filter(s => s.activities.length > 0);
    const activeSchoolsCount = activeSchoolsList.length;
    const activeSr = activeSchoolsList.filter(s => s.type === 'SR').length;
    const activeSm = activeSchoolsList.filter(s => s.type === 'SM').length;

    const totalActs = dataList.reduce((acc, s) => acc + s.activities.length, 0);
    const actsSr = dataList.filter(s => s.type === 'SR').reduce((acc, s) => acc + s.activities.length, 0);
    const actsSm = dataList.filter(s => s.type === 'SM').reduce((acc, s) => acc + s.activities.length, 0);

    const currentActiveList = dataList.filter(s => (s.scores[yearCurrent] || 0) > 0);
    const currentActiveCount = currentActiveList.length;
    const currSr = currentActiveList.filter(s => s.type === 'SR').length;
    const currSm = currentActiveList.filter(s => s.type === 'SM').length;

    const transformList = dataList.filter(s => (s.scores[yearCurrent] || 0) > (s.scores[yearPrev] || 0));
    const transformCount = transformList.length;
    const transSr = transformList.filter(s => s.type === 'SR').length;
    const transSm = transformList.filter(s => s.type === 'SM').length;

    const zeroList = dataList.filter(s => s.activities.length === 0);
    const zeroCount = zeroList.length;
    const zeroSr = zeroList.filter(s => s.type === 'SR').length;
    const zeroSm = zeroList.filter(s => s.type === 'SM').length;

    const setTxt = (id, val) => { 
        const el = document.getElementById(id);
        if(el) el.innerText = val; 
    };
    
    setTxt('kpi-total-schools', totalSchools);
    setTxt('kpi-active-schools', activeSchoolsCount);
    setTxt('kpi-sr-active', activeSr);
    setTxt('kpi-sm-active', activeSm);
    setTxt('kpi-total-acts', totalActs);
    setTxt('kpi-year-curr', currentActiveCount);
    setTxt('kpi-transform', transformCount);
    setTxt('kpi-zero', zeroCount);

    setTxt('kpi-all-sr', `SR: ${allSr}`);
    setTxt('kpi-all-sm', `SM: ${allSm}`);
    setTxt('kpi-active-sr', `SR: ${activeSr}`);
    setTxt('kpi-active-sm', `SM: ${activeSm}`);
    setTxt('kpi-acts-sr', `SR: ${actsSr}`);
    setTxt('kpi-acts-sm', `SM: ${actsSm}`);
    setTxt('kpi-curr-sr', `SR: ${currSr}`);
    setTxt('kpi-curr-sm', `SM: ${currSm}`);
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

// 4. INTERACTIVE CARD FILTER (Bilik Dashboard)
window.setCardFilter = function(type) {
    activeCardFilter = type;
    
    const cards = ['ALL', 'ACTIVE', 'SR', 'SM', 'TOTAL_ACTS', 'CURRENT', 'TRANSFORM', 'ZERO'];
    cards.forEach(c => {
        const el = document.getElementById(`card-${c}`);
        if(el) el.classList.remove('ring-4', 'ring-offset-2', 'ring-indigo-300', 'active-filter');
    });

    const activeEl = document.getElementById(`card-${type}`);
    if(activeEl) activeEl.classList.add('active-filter', 'ring-4', 'ring-offset-2', 'ring-indigo-300');

    const statusLabels = {
        'ALL': 'SEMUA SEKOLAH (KESELURUHAN)',
        'ACTIVE': 'SEKOLAH TERLIBAT (ADA REKOD)',
        'SR': 'SEKOLAH RENDAH TERLIBAT (ADA REKOD)',
        'SM': 'SEKOLAH MENENGAH TERLIBAT (ADA REKOD)',
        'TOTAL_ACTS': 'SENARAI MENGIKUT JUMLAH PENYERTAAN',
        'CURRENT': `SEKOLAH AKTIF TAHUN ${yearCurrent}`,
        'TRANSFORM': 'SEKOLAH YANG MENINGKAT (TRANSFORMASI)',
        'ZERO': 'SEKOLAH TIADA PENYERTAAN (SIFAR)'
    };
    
    const labelEl = document.getElementById('displayFilterStatus');
    if(labelEl) {
        labelEl.innerText = statusLabels[type] || type;
        labelEl.className = "uppercase font-extrabold ml-1"; 
        if (type === 'ZERO') labelEl.classList.add('text-red-600');
        else if (type === 'TRANSFORM') labelEl.classList.add('text-orange-500');
        else if (type === 'CURRENT') labelEl.classList.add('text-green-600');
        else if (type === 'SR') labelEl.classList.add('text-cyan-600');
        else if (type === 'SM') labelEl.classList.add('text-fuchsia-600');
        else labelEl.classList.add('text-blue-600');
    }

    applyFilters();
}

// 5. FILTER PUSAT & RENDER JADUAL (Pusat Kawalan Penapisan)
window.applyFilters = function() {
    const parlimenFilter = document.getElementById('filterParlimen')?.value || 'ALL';
    const daerahFilter = document.getElementById('filterDaerah')?.value || 'ALL';

    // 1. TAPISAN KAWASAN (Dropdown)
    let baseFiltered = [...globalData]; 

    if (daerahFilter !== 'ALL') {
        baseFiltered = baseFiltered.filter(s => s.daerah === daerahFilter);
    }
    if (parlimenFilter !== 'ALL') {
        baseFiltered = baseFiltered.filter(s => s.parlimen === parlimenFilter);
    }

    // 2. KEMASKINI KPI & TAB PROGRAM (Dinamic Cascading)
    updateKPICards(baseFiltered);
    rebuildProgramStats(baseFiltered);
    renderProgramTable();

    // 3. TAPISAN KAD AKTIF (Active Card Filter - Cth: Hanya SR, atau Zero)
    let tableFiltered = [...baseFiltered];
    
    if (activeCardFilter === 'ACTIVE') {
        tableFiltered = tableFiltered.filter(s => s.activities.length > 0);
        tableFiltered.sort((a, b) => b.activities.length - a.activities.length);
    } 
    else if (activeCardFilter === 'SR') {
        tableFiltered = tableFiltered.filter(s => s.type === 'SR' && s.activities.length > 0);
        tableFiltered.sort((a, b) => b.activities.length - a.activities.length);
    }
    else if (activeCardFilter === 'SM') {
        tableFiltered = tableFiltered.filter(s => s.type === 'SM' && s.activities.length > 0);
        tableFiltered.sort((a, b) => b.activities.length - a.activities.length);
    }
    else if (activeCardFilter === 'TOTAL_ACTS') {
        tableFiltered = tableFiltered.filter(s => s.activities.length > 0);
        tableFiltered.sort((a, b) => b.activities.length - a.activities.length);
    }
    else if (activeCardFilter === 'CURRENT') {
        tableFiltered = tableFiltered.filter(s => (s.scores[yearCurrent] || 0) > 0);
        tableFiltered.sort((a, b) => b.scores[yearCurrent] - a.scores[yearCurrent]);
    }
    else if (activeCardFilter === 'TRANSFORM') {
        tableFiltered = tableFiltered.filter(s => (s.scores[yearCurrent] || 0) > (s.scores[yearPrev] || 0));
        tableFiltered.sort((a, b) => {
            const gapA = (a.scores[yearCurrent] - a.scores[yearPrev]);
            const gapB = (b.scores[yearCurrent] - b.scores[yearPrev]);
            return gapB - gapA;
        });
    }
    else if (activeCardFilter === 'ZERO') {
        tableFiltered = tableFiltered.filter(s => s.activities.length === 0);
        tableFiltered.sort((a, b) => a.nama.localeCompare(b.nama));
    }
    else {
        // Lalai: Susun berdasarkan skor tahun semasa tertinggi
        tableFiltered.sort((a, b) => (b.scores[yearCurrent] || 0) - (a.scores[yearCurrent] || 0));
    }

    filteredDataForCSV = tableFiltered; 
    renderTable(tableFiltered);
}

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
        span.textContent = 'Tiada rekod sekolah dalam kategori ini.';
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
        const totalActs = s.activities.length;
        const rowClass = totalActs === 0 ? 'bg-red-50/30' : 'bg-white';

        const tr = document.createElement('tr');
        tr.className = `${rowClass} border-b border-slate-50 hover:bg-indigo-50/50 transition group`;

        const tdKod = document.createElement('td');
        tdKod.className = 'px-6 py-3 font-mono text-xs font-bold text-slate-500 group-hover:text-indigo-600';
        tdKod.textContent = s.kod;

        const tdNama = document.createElement('td');
        tdNama.className = 'px-6 py-3 font-bold text-slate-700 text-xs md:text-sm';
        tdNama.appendChild(document.createTextNode(s.nama || '-'));

        const metaDiv = document.createElement('div');
        metaDiv.className = 'flex items-center gap-2 mt-0.5';
        const parlimenSpan = document.createElement('span');
        parlimenSpan.className = 'text-[9px] text-slate-400 uppercase tracking-wide font-semibold';
        parlimenSpan.textContent = s.parlimen;
        const typeSpan = document.createElement('span');
        typeSpan.className = 'text-[9px] px-1.5 py-0.5 rounded border border-slate-200 bg-slate-50 text-slate-500 font-bold';
        typeSpan.textContent = s.type;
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
        
        if (totalActs === 0) {
            badge.className = 'inline-flex items-center gap-1 bg-red-50 text-red-600 text-[10px] px-2 py-1 rounded font-bold border border-red-100';
            badge.textContent = 'SIFAR';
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
        btn.title = 'Lihat Perincian';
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
        emptyTd.textContent = 'Tiada rekod program direkodkan untuk saringan ini.';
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
            { text: prog.name, cls: 'px-6 py-3 font-bold text-slate-700 text-xs md:text-sm leading-snug' },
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
        Swal.fire("Tiada Data", "Sila pilih filter yang mempunyai data.", "info");
        return;
    }

    let csvContent = `KOD SEKOLAH,NAMA SEKOLAH,JENIS SEKOLAH,DAERAH,PARLIMEN,SKOR ${yearCurrent},SKOR ${yearPrev},JUMLAH AKTIVITI,STATUS\n`;

    filteredDataForCSV.forEach(s => {
        const cleanNama = `"${s.nama.replace(/"/g, '""')}"`;
        const cleanDaerah = `"${s.daerah || '-'}"`;
        const cleanParlimen = `"${s.parlimen}"`;
        const sCurr = s.scores[yearCurrent] || 0;
        const sPrev = s.scores[yearPrev] || 0;
        let status = "KEKAL";
        if(s.activities.length === 0) status = "SIFAR";
        else if(sCurr > sPrev) status = "NAIK";
        else if(sCurr < sPrev) status = "TURUN";

        csvContent += `${s.kod},${cleanNama},${s.type},${cleanDaerah},${cleanParlimen},${sCurr},${sPrev},${s.activities.length},${status}\n`;
    });

    const blob = new Blob(["\uFEFF" + csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    try {
        const link = document.createElement("a");
        link.href = url;
        const fileName = `Analisa_PPPDM_${activeCardFilter}_${new Date().toISOString().slice(0,10)}.csv`;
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
    document.getElementById('schoolDetailCard').classList.remove('hidden');
    
    document.getElementById('detailKod').innerText = school.kod;
    document.getElementById('detailNama').innerText = school.nama;
    document.getElementById('txtParlimen').innerText = school.parlimen;
    
    document.getElementById('scoreCurr').innerText = school.scores[yearCurrent] || 0;
    document.getElementById('scorePrev').innerText = school.scores[yearPrev] || 0;

    const list = document.getElementById('activityList');
    clearElement(list);

    const sortedActs = school.activities.sort((a,b) => b.tahun - a.tahun);

    if (sortedActs.length === 0) {
        const emptyBox = document.createElement('div');
        emptyBox.className = 'p-6 bg-red-50 border border-red-100 border-dashed rounded-xl text-center text-red-400 text-xs font-bold italic';
        const warnIcon = document.createElement('i');
        warnIcon.className = 'fas fa-exclamation-circle mb-2 text-lg block';
        emptyBox.appendChild(warnIcon);
        emptyBox.appendChild(document.createTextNode('Sekolah ini belum pernah menyertai sebarang program.'));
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
            progSpan.textContent = act.program;
            itemDiv.appendChild(yearSpan);
            itemDiv.appendChild(progSpan);
            fragment.appendChild(itemDiv);
        });
        list.appendChild(fragment);
    }
}

window.closeDetail = function() {
    document.getElementById('schoolDetailCard').classList.add('hidden');
}

window.handleSearch = function(query) {
    const resultBox = document.getElementById('searchResults');
    if (query.length < 3) {
        resultBox.classList.add('hidden');
        return;
    }

    const q = query.toUpperCase();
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
            nameDiv.textContent = s.nama;
            const kodDiv = document.createElement('div');
            kodDiv.className = 'text-[9px] text-slate-400 font-mono font-bold';
            kodDiv.textContent = s.kod;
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
    
    // 4. Tunjukkan section yang dipilih
    const activeView = document.getElementById(`view-${view}`);
    if (activeView) activeView.classList.remove('hidden');
}