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
import { AchievementService } from '/js/services/achievement.service.js';
import { toggleLoading, uploadFileToDrive } from '/js/core/helpers.js';
import { populateDropdown } from '/js/config/dropdowns.js';

let db = null;
let globalData = [];
let filteredDataForCSV = []; 
let processedSchools = {};

let programStats = {};
let schoolTypeMap = {};
let schoolDaerahMap = {};
let schoolMetaByKod = {};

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
let pencapaianRawList = [];
let allPencapaianRecords = [];
let filteredAllPencapaianForCSV = [];
let participatingSchoolsForPencapaian = [];
let programSubmitBusy = false;
let penyertaanSubmitBusy = false;
let pencapaianSubmitBusy = false;
let editPencapaianSubmitBusy = false;
const ADMIN_ROLES = ['SUPER_ADMIN', 'ADMIN', 'PPD_UNIT', 'JPNMEL'];
const ALLOWED_PPPDM_PERINGKAT = ['NEGERI', 'KEBANGSAAN'];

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

function sanitizeExternalUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return null;
    const trimmed = rawUrl.trim();
    if (!trimmed || trimmed === '#') return null;
    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
            return parsed.href;
        }
        return null;
    } catch {
        return null;
    }
}

function getPppdmProgramNameSet() {
    return new Set(
        (pppdmProgramsList || [])
            .map(p => toUpperText(p && p.nama_program))
            .filter(Boolean)
    );
}

function isRecordInPppdmProgramList(item, programSet = getPppdmProgramNameSet()) {
    if (!item) return false;
    const jenisUpper = toUpperText(item.jenis_rekod, 'PERTANDINGAN');
    if (jenisUpper !== 'PERTANDINGAN') return false;
    const progUpper = toUpperText(item.nama_pertandingan);
    return Boolean(progUpper && programSet.has(progUpper));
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
    schoolMetaByKod = {};

    sekolahData.forEach(s => {
        schoolDaerahMap[s.kod_sekolah] = s.daerah || 'TIADA REKOD';
        schoolTypeMap[s.kod_sekolah] = classifyJenisSekolah(s.jenis_sekolah);
        schoolMetaByKod[toUpperText(s.kod_sekolah)] = {
            nama_sekolah: toUpperText(s.nama_sekolah, s.kod_sekolah),
            jenis_sekolah: toUpperText(s.jenis_sekolah),
            daerah: toUpperText(s.daerah, 'TIADA REKOD'),
            parlimen: toUpperText(s.parlimen, 'LAIN-LAIN')
        };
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

        const [resAnalisa, resSekolah, resPencapaian, resProgram] = await Promise.all([
            db.from('view_smpid_pppdm_analisa').select('*'),
            db.from('smpid_sekolah_data').select('kod_sekolah, nama_sekolah, jenis_sekolah, daerah, parlimen'),
            db.from('smpid_pencapaian')
                .select('id, kod_sekolah, kategori, jawatan, nama_peserta, nama_pertandingan, peringkat, tahun, pencapaian, pautan_bukti, jenis_rekod, penyedia, created_at')
                .order('id', { ascending: false }),
            db.from('smpid_pppdm_program')
                .select('id, kod_program, nama_program, kategori, status_aktif')
                .order('id', { ascending: false })
        ]);

        if (resAnalisa.error) throw resAnalisa.error;
        if (resSekolah.error) throw resSekolah.error;
        if (resProgram.error) throw resProgram.error;

        let sekolahDataRaw = resSekolah.data;
        let analisaDataRaw = resAnalisa.data;
        allPencapaianRecords = !resPencapaian.error && Array.isArray(resPencapaian.data) ? resPencapaian.data : [];
        pppdmProgramsList = Array.isArray(resProgram.data) ? resProgram.data : [];
        renderAdminProgramTable();
        populateProgramSelectDropdown();
        populateEditProgramDatalist();

        const userRole = localStorage.getItem(APP_CONFIG.SESSION.USER_ROLE);
        const userKod = localStorage.getItem(APP_CONFIG.SESSION.USER_KOD);

        if (['ADMIN', 'PPD_UNIT'].includes(userRole) && userKod && APP_CONFIG.PPD_MAPPING && APP_CONFIG.PPD_MAPPING[userKod]) {
            const daerahDibenarkan = APP_CONFIG.PPD_MAPPING[userKod];
            
            sekolahDataRaw = sekolahDataRaw.filter(s => s.daerah === daerahDibenarkan || s.kod_sekolah === userKod);
            const validSchoolCodes = sekolahDataRaw.map(s => s.kod_sekolah);
            analisaDataRaw = analisaDataRaw.filter(a => validSchoolCodes.includes(a.kod_sekolah));
            allPencapaianRecords = allPencapaianRecords.filter(p => validSchoolCodes.includes(p.kod_sekolah));
        }

        const registeredProgramSet = getPppdmProgramNameSet();
        pencapaianRawList = allPencapaianRecords.filter(item => {
            const peringkatUpper = toUpperText(item && item.peringkat);
            return ALLOWED_PPPDM_PERINGKAT.includes(peringkatUpper) && isRecordInPppdmProgramList(item, registeredProgramSet);
        });

        buildSchoolMetadataMap(sekolahDataRaw);
        const senaraiKodPPD = APP_CONFIG.PPD_MAPPING ? Object.keys(APP_CONFIG.PPD_MAPPING) : ['M010', 'M020', 'M030'];
        validSchoolsList = (sekolahDataRaw || [])
            .filter(s => s && s.kod_sekolah && !senaraiKodPPD.includes(s.kod_sekolah))
            .sort((a, b) => String(a.nama_sekolah || a.kod_sekolah).localeCompare(String(b.nama_sekolah || b.kod_sekolah)));
        populateEditSekolahDropdown();
        
        const data = analisaDataRaw;
        const calYear = new Date().getFullYear();
        const yearSet = new Set([calYear]);
        (data || []).forEach(row => {
            const yr = Number(row && row.tahun);
            if (!Number.isNaN(yr) && yr > 0) {
                yearSet.add(yr);
            }
        });
        allPencapaianRecords.forEach(row => {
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
            td.colSpan = 7;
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
        'header-highest-achievement': `PENCAPAIAN TERTINGGI (${yearCurrent})`,
        'label-year-active': String(yearCurrent),
        'label-year-acts': String(yearCurrent),
        'label-year-trans': String(yearCurrent),
        'label-year-zero': String(yearCurrent),
        'detail-lbl-curr': `TAHUN ${yearCurrent}`,
        'detail-lbl-prev': `TAHUN ${yearPrev}`,
        'header-prog-curr': `TAHUN ${yearCurrent}`,
        'header-prog-prev': `TAHUN ${yearPrev}`,
        'lblAdminPppdmYear': String(yearCurrent),
        'lbl-pencapaian-year': String(yearCurrent),
        'badgePencapaianYearTitle': String(yearCurrent)
    };

    for (const [id, text] of Object.entries(ids)) {
        const el = document.getElementById(id);
        if (el) el.textContent = toUpperText(text);
    }
}

function populateTahunAnalisaFilter() {
    const calYear = new Date().getFullYear();
    const selectIds = ['filterTahunPppdm', 'filterProgramTahun', 'filterPencapaianTahun'];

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

    ['filterTahunPppdm', 'filterProgramTahun', 'filterPencapaianTahun'].forEach(selectId => {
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

function getPeringkatWeight(peringkat) {
    const p = toUpperText(peringkat);
    if (p === 'KEBANGSAAN') return 200;
    if (p === 'NEGERI') return 100;
    return 0;
}

function getPencapaianWeight(pencapaian) {
    const val = toUpperText(pencapaian);
    if (!val) return 0;
    if (val.includes('NAIB JOHAN') || val.includes('PERAK') || val.includes('SILVER') || val.includes('TEMPAT KEDUA') || val.includes('TEMPAT KE-2') || val.includes('TEMPAT 2')) {
        return 80;
    }
    if (val.includes('JOHAN') || val.includes('EMAS') || val.includes('GOLD') || val.includes('TEMPAT PERTAMA') || val.includes('TEMPAT KE-1') || val.includes('TEMPAT 1') || val.includes('JUARA')) {
        return 90;
    }
    if (val.includes('KETIGA') || val.includes('GANGSA') || val.includes('BRONZE') || val.includes('TEMPAT KE-3') || val.includes('TEMPAT 3')) {
        return 70;
    }
    if (val.includes('KEEMPAT') || val.includes('TEMPAT KE-4') || val.includes('TEMPAT 4')) {
        return 60;
    }
    if (val.includes('KELIMA') || val.includes('TEMPAT KE-5') || val.includes('TEMPAT 5')) {
        return 50;
    }
    if (val.includes('SAGUHATI') || val.includes('KHAS') || val.includes('HARAPAN') || val.includes('FINALIS') || val.includes('AKHIR')) {
        return 40;
    }
    if (val.includes('PENYERTAAN') || val.includes('PESERTA') || val.includes('SIJIL')) {
        return 20;
    }
    return 30;
}

function getAchievementCompositeScore(item) {
    return getPeringkatWeight(item.peringkat) * 100 + getPencapaianWeight(item.pencapaian);
}

function getHighestAchievementForYear(school, targetYear) {
    const list = school && school.achievementsByYear ? school.achievementsByYear[targetYear] : null;
    return Array.isArray(list) && list.length > 0 ? list[0] : null;
}

function processData(rawData) {
    processedSchools = {};
    const senaraiKodPPD = APP_CONFIG.PPD_MAPPING ? Object.keys(APP_CONFIG.PPD_MAPPING) : ['M010', 'M020', 'M030'];
    const uniqueParticipationKeys = new Set();
    
    rawData.forEach(row => {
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
                activities: [],
                achievementsByYear: {},
                achievements: []
            };
            processedSchools[row.kod_sekolah].scores[yearCurrent] = 0;
            processedSchools[row.kod_sekolah].scores[yearPrev] = 0;
        }

        if (row.nama_program) {
            const progUpper = toUpperText(row.nama_program);
            const dedupKey = `${toUpperText(row.kod_sekolah)}|${row.tahun || ''}|${progUpper}`;
            if (!uniqueParticipationKeys.has(dedupKey)) {
                uniqueParticipationKeys.add(dedupKey);
                if (row.tahun) {
                    processedSchools[row.kod_sekolah].scores[row.tahun] = (processedSchools[row.kod_sekolah].scores[row.tahun] || 0) + 1;
                }
                processedSchools[row.kod_sekolah].activities.push({
                    tahun: row.tahun,
                    program: progUpper
                });
            }
        }
    });

    pencapaianRawList.forEach(item => {
        const kod = toUpperText(item && item.kod_sekolah);
        if (!kod || senaraiKodPPD.includes(kod) || !processedSchools[kod]) return;

        const peringkatUpper = toUpperText(item.peringkat);
        const jenisUpper = toUpperText(item.jenis_rekod, 'PERTANDINGAN');
        if (jenisUpper !== 'PERTANDINGAN' || !ALLOWED_PPPDM_PERINGKAT.includes(peringkatUpper)) return;

        const yr = Number(item.tahun);
        const entry = {
            id: item.id,
            kod_sekolah: kod,
            tahun: yr,
            program: toUpperText(item.nama_pertandingan),
            peringkat: peringkatUpper,
            pencapaian: toUpperText(item.pencapaian),
            nama_peserta: toUpperText(item.nama_peserta),
            rankScore: getAchievementCompositeScore({
                peringkat: peringkatUpper,
                pencapaian: item.pencapaian
            })
        };

        processedSchools[kod].achievements.push(entry);
        if (!Number.isNaN(yr) && yr > 0) {
            if (!processedSchools[kod].achievementsByYear[yr]) {
                processedSchools[kod].achievementsByYear[yr] = [];
            }
            processedSchools[kod].achievementsByYear[yr].push(entry);
        }
    });

    Object.values(processedSchools).forEach(school => {
        school.achievements.sort((a, b) => (b.tahun - a.tahun) || (b.rankScore - a.rankScore));
        Object.keys(school.achievementsByYear).forEach(yrKey => {
            school.achievementsByYear[yrKey].sort((a, b) => b.rankScore - a.rankScore);
        });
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

    const pencapaianJenisSelect = document.getElementById('filterPencapaianJenis');
    if (pencapaianJenisSelect && pencapaianJenisSelect.value !== normalized) {
        pencapaianJenisSelect.value = normalized;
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
    window.renderAllPencapaianTable();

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
        emptyTd.colSpan = 7;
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

        const tdHighest = document.createElement('td');
        tdHighest.className = 'px-6 py-3 text-center bg-amber-50/20 border-r border-slate-100';
        const yearAchievements = (s.achievementsByYear && s.achievementsByYear[yearCurrent]) || [];
        const topAchievement = yearAchievements.length > 0 ? yearAchievements[0] : null;

        if (topAchievement) {
            const achWrap = document.createElement('div');
            achWrap.className = 'inline-flex flex-col items-center gap-1 max-w-[200px]';

            const badgeRow = document.createElement('div');
            badgeRow.className = 'inline-flex flex-wrap items-center justify-center gap-1';

            const levelSpan = document.createElement('span');
            levelSpan.className = topAchievement.peringkat === 'KEBANGSAAN'
                ? 'px-1.5 py-0.5 rounded bg-purple-100 text-purple-700 border border-purple-200 text-[9px] font-black'
                : 'px-1.5 py-0.5 rounded bg-blue-100 text-blue-700 border border-blue-200 text-[9px] font-black';
            levelSpan.textContent = topAchievement.peringkat;

            const awardSpan = document.createElement('span');
            awardSpan.className = 'px-2 py-0.5 rounded bg-amber-100 text-amber-800 border border-amber-300 text-[10px] font-black';
            awardSpan.textContent = topAchievement.pencapaian;

            badgeRow.appendChild(levelSpan);
            badgeRow.appendChild(awardSpan);
            achWrap.appendChild(badgeRow);

            const progCaption = document.createElement('span');
            progCaption.className = 'text-[9px] font-semibold text-slate-500 leading-tight line-clamp-1';
            progCaption.title = topAchievement.program;
            progCaption.textContent = yearAchievements.length > 1
                ? `${topAchievement.program} (+${yearAchievements.length - 1})`
                : topAchievement.program;
            achWrap.appendChild(progCaption);

            tdHighest.appendChild(achWrap);
        } else {
            const dashSpan = document.createElement('span');
            dashSpan.className = 'text-xs font-bold text-slate-300';
            dashSpan.textContent = '-';
            tdHighest.appendChild(dashSpan);
        }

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
        tr.appendChild(tdHighest);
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

    let csvContent = `KOD SEKOLAH,NAMA SEKOLAH,JENIS SEKOLAH,DAERAH,PARLIMEN,SKOR ${yearCurrent},SKOR ${yearPrev},PERINGKAT TERTINGGI ${yearCurrent},PENCAPAIAN TERTINGGI ${yearCurrent},PROGRAM PENCAPAIAN ${yearCurrent},JUMLAH AKTIVITI,STATUS\n`;

    filteredDataForCSV.forEach(s => {
        const cleanNama = `"${toUpperText(s.nama).replace(/"/g, '""')}"`;
        const cleanDaerah = `"${toUpperText(s.daerah, '-').replace(/"/g, '""')}"`;
        const cleanParlimen = `"${toUpperText(s.parlimen).replace(/"/g, '""')}"`;
        const sCurr = s.scores[yearCurrent] || 0;
        const sPrev = s.scores[yearPrev] || 0;
        const topAch = getHighestAchievementForYear(s, yearCurrent);
        const topPeringkat = topAch ? `"${toUpperText(topAch.peringkat).replace(/"/g, '""')}"` : '"-"';
        const topPencapaian = topAch ? `"${toUpperText(topAch.pencapaian).replace(/"/g, '""')}"` : '"-"';
        const topProgram = topAch ? `"${toUpperText(topAch.program).replace(/"/g, '""')}"` : '"-"';
        let status = "KEKAL";
        if (sCurr === 0 && sPrev === 0) status = "SIFAR";
        else if (sCurr === 0 && sPrev > 0) status = `SIFAR ${yearCurrent}`;
        else if(sCurr > sPrev) status = "NAIK";
        else if(sCurr < sPrev) status = "TURUN";

        csvContent += `${s.kod},${cleanNama},${s.type},${cleanDaerah},${cleanParlimen},${sCurr},${sPrev},${topPeringkat},${topPencapaian},${topProgram},${s.activities.length},${status}\n`;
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

    const achievementListEl = document.getElementById('detailHighestAchievementList');
    if (achievementListEl) {
        clearElement(achievementListEl);
        const schoolAchievements = Array.isArray(school.achievements) ? school.achievements : [];

        if (schoolAchievements.length === 0) {
            const emptyAch = document.createElement('div');
            emptyAch.className = 'p-4 bg-white/80 border border-amber-200 border-dashed rounded-xl text-center text-amber-700/70 text-xs font-bold';
            emptyAch.textContent = 'TIADA REKOD PENCAPAIAN PERINGKAT NEGERI ATAU KEBANGSAAN.';
            achievementListEl.appendChild(emptyAch);
        } else {
            const achFrag = document.createDocumentFragment();
            schoolAchievements.forEach((ach, idx) => {
                const card = document.createElement('div');
                card.className = idx === 0
                    ? 'flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-3 rounded-xl bg-white border-2 border-amber-300 shadow-sm'
                    : 'flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-3 rounded-xl bg-white border border-amber-100 shadow-sm';

                const leftWrap = document.createElement('div');
                leftWrap.className = 'min-w-0 space-y-1';

                const topBadges = document.createElement('div');
                topBadges.className = 'flex flex-wrap items-center gap-1.5';

                const yrBadge = document.createElement('span');
                yrBadge.className = 'px-2 py-0.5 rounded bg-slate-800 text-white text-[10px] font-black';
                yrBadge.textContent = String(ach.tahun || '-');

                const lvlBadge = document.createElement('span');
                lvlBadge.className = ach.peringkat === 'KEBANGSAAN'
                    ? 'px-2 py-0.5 rounded bg-purple-100 text-purple-700 border border-purple-200 text-[10px] font-black'
                    : 'px-2 py-0.5 rounded bg-blue-100 text-blue-700 border border-blue-200 text-[10px] font-black';
                lvlBadge.textContent = ach.peringkat;

                const awardBadge = document.createElement('span');
                awardBadge.className = 'px-2.5 py-0.5 rounded bg-amber-100 text-amber-800 border border-amber-300 text-[10px] font-black';
                awardBadge.textContent = ach.pencapaian;

                topBadges.appendChild(yrBadge);
                topBadges.appendChild(lvlBadge);
                topBadges.appendChild(awardBadge);
                leftWrap.appendChild(topBadges);

                const progLine = document.createElement('div');
                progLine.className = 'text-xs font-bold text-slate-800 leading-snug';
                progLine.textContent = ach.program;
                leftWrap.appendChild(progLine);

                if (ach.nama_peserta && ach.nama_peserta !== school.nama) {
                    const pesertaLine = document.createElement('div');
                    pesertaLine.className = 'text-[10px] font-semibold text-slate-500';
                    pesertaLine.textContent = `PESERTA / PASUKAN: ${ach.nama_peserta}`;
                    leftWrap.appendChild(pesertaLine);
                }

                card.appendChild(leftWrap);
                achFrag.appendChild(card);
            });
            achievementListEl.appendChild(achFrag);
        }
    }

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
    const viewPencapaian = document.getElementById('view-pencapaian');
    if (viewPencapaian) viewPencapaian.classList.add('hidden');
    
    const activeView = document.getElementById(`view-${view}`);
    if (activeView) activeView.classList.remove('hidden');
    if (view === 'pencapaian') {
        window.renderAllPencapaianTable();
    }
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
    populateEditProgramDatalist();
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
        'kod_sekolah,nama_program,tahun,penyertaan,peringkat,pencapaian\n' +
        `${sampleSchool},${escapedProg},${sampleTahun},TRUE,NEGERI,JOHAN\n`;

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
                const peringkatCsv = toUpperText(normalized.peringkat);
                const pencapaianCsv = toUpperText(normalized.pencapaian);
                const pesertaCsv = toUpperText(normalized.nama_peserta);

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
                const hasAchievementInput = Boolean(peringkatCsv || pencapaianCsv);
                const isAchievementValid = !hasAchievementInput || (ALLOWED_PPPDM_PERINGKAT.includes(peringkatCsv) && Boolean(pencapaianCsv));
                const isValid = isSchoolValid && isProgValid && isYearValid && isAchievementValid;

                let statusMsg = 'SAH';
                if (!isSchoolValid) statusMsg = 'KOD SEKOLAH TIDAK SAH';
                else if (!isProgValid) statusMsg = 'NAMA PROGRAM TIDAK SAH';
                else if (!isYearValid) statusMsg = 'TAHUN TIDAK SAH';
                else if (!isAchievementValid) statusMsg = 'PERINGKAT MESTI NEGERI / KEBANGSAAN & ADA PENCAPAIAN';

                if (isValid) {
                    const rowObj = {
                        kod_sekolah: kodSekolah,
                        program_id: progObj.id,
                        nama_program: toUpperText(progObj.nama_program),
                        nama_sekolah: toUpperText(validSchoolMap.get(kodSekolah), kodSekolah),
                        tahun: tahunCsv,
                        penyertaan: penyertaanBool,
                        peringkat: hasAchievementInput ? peringkatCsv : '',
                        pencapaian: hasAchievementInput ? pencapaianCsv : '',
                        nama_peserta: pesertaCsv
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
        const penyertaanPayload = parsedCsvValidRows.map(r => ({
            kod_sekolah: r.kod_sekolah,
            program_id: r.program_id,
            tahun: r.tahun,
            penyertaan: r.penyertaan
        }));

        const { error } = await db
            .from('smpid_pppdm_penyertaan')
            .upsert(penyertaanPayload, { onConflict: 'kod_sekolah,program_id,tahun' });

        if (error) throw error;

        const achievementRows = parsedCsvValidRows.filter(
            r => ALLOWED_PPPDM_PERINGKAT.includes(r.peringkat) && r.pencapaian
        );
        for (const row of achievementRows) {
            const isDuplicateAch = pencapaianRawList.some(
                existing =>
                    toUpperText(existing.kod_sekolah) === row.kod_sekolah &&
                    toUpperText(existing.nama_pertandingan) === row.nama_program &&
                    Number(existing.tahun) === Number(row.tahun) &&
                    toUpperText(existing.peringkat) === row.peringkat &&
                    toUpperText(existing.pencapaian) === row.pencapaian
            );
            if (!isDuplicateAch) {
                await AchievementService.create({
                    kod_sekolah: row.kod_sekolah,
                    kategori: 'SEKOLAH',
                    nama_peserta: row.nama_peserta || row.nama_sekolah,
                    nama_pertandingan: row.nama_program,
                    peringkat: row.peringkat,
                    tahun: row.tahun,
                    pencapaian: row.pencapaian,
                    pautan_bukti: '',
                    jenis_rekod: 'PERTANDINGAN',
                    penyedia: 'PPPDM'
                });
            }
        }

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

function populateTahunPencapaianDropdown() {
    const select = document.getElementById('selectTahunPencapaianPppdm');
    if (!select) return;
    const calYear = new Date().getFullYear();
    const yearSet = new Set([calYear + 1, calYear, calYear - 1, calYear - 2, ...availableYears]);
    const sortedYears = [...yearSet].sort((a, b) => b - a);
    clearElement(select);

    const fragment = document.createDocumentFragment();
    sortedYears.forEach(yr => {
        const opt = document.createElement('option');
        opt.value = String(yr);
        opt.textContent = yr === calYear ? `${yr} (TAHUN SEMASA)` : String(yr);
        fragment.appendChild(opt);
    });
    select.appendChild(fragment);
    select.value = String(yearCurrent);
}

function populateProgramPencapaianDropdown() {
    const select = document.getElementById('selectProgramPencapaianPppdm');
    if (!select) return;
    const prevVal = select.value;
    clearElement(select);

    const fragment = document.createDocumentFragment();
    const defaultOpt = document.createElement('option');
    defaultOpt.value = '';
    defaultOpt.textContent = '-- PILIH PERTANDINGAN --';
    fragment.appendChild(defaultOpt);

    pppdmProgramsList.forEach(prog => {
        const opt = document.createElement('option');
        opt.value = String(prog.id);
        opt.textContent = toUpperText(prog.nama_program);
        fragment.appendChild(opt);
    });
    select.appendChild(fragment);

    if (prevVal && pppdmProgramsList.some(p => String(p.id) === prevVal)) {
        select.value = prevVal;
    } else if (pppdmProgramsList.length > 0) {
        select.value = String(pppdmProgramsList[0].id);
    }
}

async function populateSekolahPencapaianDropdown(programIdVal, tahunVal) {
    const participatingCodes = new Set();
    const selectedProg = pppdmProgramsList.find(p => String(p.id) === String(programIdVal));
    const namaProgramUpper = selectedProg ? toUpperText(selectedProg.nama_program) : '';

    if (db && programIdVal && !Number.isNaN(tahunVal)) {
        const { data, error } = await db
            .from('smpid_pppdm_penyertaan')
            .select('kod_sekolah')
            .eq('program_id', parseInt(programIdVal, 10))
            .eq('tahun', tahunVal)
            .eq('penyertaan', true);

        if (!error && Array.isArray(data)) {
            data.forEach(row => {
                if (row && row.kod_sekolah) {
                    participatingCodes.add(toUpperText(row.kod_sekolah));
                }
            });
        }

        if (namaProgramUpper) {
            Object.values(processedSchools).forEach(school => {
                if (!school || !Array.isArray(school.activities)) return;
                const hasJoined = school.activities.some(
                    act => Number(act.tahun) === Number(tahunVal) && toUpperText(act.program) === namaProgramUpper
                );
                if (hasJoined) {
                    participatingCodes.add(toUpperText(school.kod));
                }
            });
        }
    }

    participatingSchoolsForPencapaian = validSchoolsList
        .filter(s => participatingCodes.has(toUpperText(s.kod_sekolah)))
        .sort((a, b) => toUpperText(a.nama_sekolah, a.kod_sekolah).localeCompare(toUpperText(b.nama_sekolah, b.kod_sekolah)));

    const countBadge = document.getElementById('countSekolahMenyertaiPppdm');
    if (countBadge) {
        countBadge.textContent = `${participatingSchoolsForPencapaian.length} SEKOLAH`;
    }

    window.filterSekolahPencapaianDropdown();
}

window.filterSekolahPencapaianDropdown = function() {
    const select = document.getElementById('selectSekolahPencapaianPppdm');
    if (!select) return;

    const prevVal = toUpperText(select.value);
    const searchVal = toUpperText(document.getElementById('searchSekolahPencapaianPppdm')?.value);

    let filteredSchools = [...participatingSchoolsForPencapaian];
    if (searchVal) {
        filteredSchools = filteredSchools
            .filter(s => {
                const kod = toUpperText(s.kod_sekolah);
                const nama = toUpperText(s.nama_sekolah);
                return kod.includes(searchVal) || nama.includes(searchVal);
            })
            .sort((a, b) => {
                const aKod = toUpperText(a.kod_sekolah);
                const bKod = toUpperText(b.kod_sekolah);
                const aPrefix = aKod.startsWith(searchVal) ? 0 : 1;
                const bPrefix = bKod.startsWith(searchVal) ? 0 : 1;
                if (aPrefix !== bPrefix) return aPrefix - bPrefix;
                return toUpperText(a.nama_sekolah, aKod).localeCompare(toUpperText(b.nama_sekolah, bKod));
            });
    }

    clearElement(select);
    const fragment = document.createDocumentFragment();
    const defaultOpt = document.createElement('option');
    defaultOpt.value = '';

    if (participatingSchoolsForPencapaian.length === 0) {
        defaultOpt.textContent = '-- TIADA SEKOLAH MENYERTAI PERTANDINGAN INI --';
        select.disabled = true;
    } else if (filteredSchools.length === 0) {
        defaultOpt.textContent = '-- TIADA PADANAN KOD / NAMA SEKOLAH --';
        select.disabled = false;
    } else {
        defaultOpt.textContent = '-- PILIH SEKOLAH MENYERTAI --';
        select.disabled = false;
    }
    fragment.appendChild(defaultOpt);

    filteredSchools.forEach(s => {
        const kod = toUpperText(s.kod_sekolah);
        const nama = toUpperText(s.nama_sekolah, kod);
        const opt = document.createElement('option');
        opt.value = kod;
        opt.textContent = `${kod} - ${nama}`;
        fragment.appendChild(opt);
    });
    select.appendChild(fragment);

    const exactCodeMatch = searchVal
        ? filteredSchools.find(s => toUpperText(s.kod_sekolah) === searchVal)
        : null;

    if (exactCodeMatch) {
        select.value = toUpperText(exactCodeMatch.kod_sekolah);
    } else if (searchVal && filteredSchools.length === 1) {
        select.value = toUpperText(filteredSchools[0].kod_sekolah);
    } else if (prevVal && filteredSchools.some(s => toUpperText(s.kod_sekolah) === prevVal)) {
        select.value = prevVal;
    }
};

function renderSenaraiPencapaianModalTable(namaProgram, tahunVal) {
    const tbody = document.getElementById('tbodySenaraiPencapaianPppdm');
    const countBadge = document.getElementById('countPencapaianBerdaftar');
    if (!tbody) return;
    clearElement(tbody);

    const progUpper = toUpperText(namaProgram);
    const matchingRecords = pencapaianRawList
        .filter(item => {
            const matchYear = Number(item.tahun) === Number(tahunVal);
            const matchProg = !progUpper || toUpperText(item.nama_pertandingan) === progUpper;
            const matchLevel = ALLOWED_PPPDM_PERINGKAT.includes(toUpperText(item.peringkat));
            return matchYear && matchProg && matchLevel;
        })
        .sort((a, b) => getAchievementCompositeScore(b) - getAchievementCompositeScore(a));

    if (countBadge) {
        countBadge.textContent = `${matchingRecords.length} REKOD`;
    }

    if (matchingRecords.length === 0) {
        const tr = document.createElement('tr');
        const td = document.createElement('td');
        td.colSpan = 4;
        td.className = 'p-6 text-center text-slate-400 italic';
        td.textContent = 'TIADA REKOD PENCAPAIAN PERINGKAT NEGERI ATAU KEBANGSAAN BAGI PILIHAN INI.';
        tr.appendChild(td);
        tbody.appendChild(tr);
        return;
    }

    const schoolNameMap = new Map(
        validSchoolsList.map(s => [toUpperText(s.kod_sekolah), toUpperText(s.nama_sekolah, s.kod_sekolah)])
    );

    const fragment = document.createDocumentFragment();
    matchingRecords.forEach(rec => {
        const kod = toUpperText(rec.kod_sekolah);
        const namaSekolah = schoolNameMap.get(kod) || kod;
        const peringkatUpper = toUpperText(rec.peringkat);
        const pencapaianUpper = toUpperText(rec.pencapaian);
        const pesertaUpper = toUpperText(rec.nama_peserta);

        const tr = document.createElement('tr');
        tr.className = 'hover:bg-amber-50/40 transition';

        const tdSekolah = document.createElement('td');
        tdSekolah.className = 'px-4 py-2.5';
        const namaDiv = document.createElement('div');
        namaDiv.className = 'font-bold text-slate-800 leading-snug';
        namaDiv.textContent = `${namaSekolah} (${kod})`;
        tdSekolah.appendChild(namaDiv);

        if (pesertaUpper && pesertaUpper !== namaSekolah) {
            const pesertaDiv = document.createElement('div');
            pesertaDiv.className = 'text-[10px] font-semibold text-slate-500 mt-0.5';
            pesertaDiv.textContent = `PESERTA: ${pesertaUpper}`;
            tdSekolah.appendChild(pesertaDiv);
        }

        const tdPeringkat = document.createElement('td');
        tdPeringkat.className = 'px-4 py-2.5 text-center';
        const lvlBadge = document.createElement('span');
        lvlBadge.className = peringkatUpper === 'KEBANGSAAN'
            ? 'px-2 py-0.5 rounded bg-purple-100 text-purple-700 border border-purple-200 text-[10px] font-black'
            : 'px-2 py-0.5 rounded bg-blue-100 text-blue-700 border border-blue-200 text-[10px] font-black';
        lvlBadge.textContent = peringkatUpper;
        tdPeringkat.appendChild(lvlBadge);

        const tdPencapaian = document.createElement('td');
        tdPencapaian.className = 'px-4 py-2.5 text-center';
        const awardBadge = document.createElement('span');
        awardBadge.className = 'px-2.5 py-0.5 rounded bg-amber-100 text-amber-800 border border-amber-300 text-[10px] font-black';
        awardBadge.textContent = pencapaianUpper;
        tdPencapaian.appendChild(awardBadge);

        const tdAksi = document.createElement('td');
        tdAksi.className = 'px-4 py-2.5 text-center';
        const btnPadam = document.createElement('button');
        btnPadam.type = 'button';
        btnPadam.className = 'min-w-[36px] min-h-[36px] inline-flex items-center justify-center rounded-lg bg-red-50 hover:bg-red-500 text-red-600 hover:text-white border border-red-200 transition';
        btnPadam.title = 'PADAM REKOD PENCAPAIAN';
        const trashIcon = document.createElement('i');
        trashIcon.className = 'fas fa-trash-alt text-xs';
        btnPadam.appendChild(trashIcon);
        btnPadam.addEventListener('click', () => {
            window.padamPencapaianPppdm(rec.id);
        });
        tdAksi.appendChild(btnPadam);

        tr.appendChild(tdSekolah);
        tr.appendChild(tdPeringkat);
        tr.appendChild(tdPencapaian);
        tr.appendChild(tdAksi);
        fragment.appendChild(tr);
    });

    tbody.appendChild(fragment);
}

window.onChangeFilterPencapaianPppdm = async function() {
    const tahunVal = parseInt(document.getElementById('selectTahunPencapaianPppdm')?.value || String(yearCurrent), 10);
    const programIdVal = document.getElementById('selectProgramPencapaianPppdm')?.value || '';
    const selectedProg = pppdmProgramsList.find(p => String(p.id) === programIdVal);
    const namaProgram = selectedProg ? selectedProg.nama_program : '';

    const searchInput = document.getElementById('searchSekolahPencapaianPppdm');
    if (searchInput) searchInput.value = '';

    await populateSekolahPencapaianDropdown(programIdVal, tahunVal);
    renderSenaraiPencapaianModalTable(namaProgram, tahunVal);
};

window.openModalPppdmPencapaian = async function() {
    if (!isPppdmAdminUser()) return;
    const modal = document.getElementById('modalPppdmPencapaian');
    if (!modal) return;
    modal.classList.remove('hidden');

    populateTahunPencapaianDropdown();
    try {
        await loadPppdmPrograms();
        populateProgramPencapaianDropdown();
        await window.onChangeFilterPencapaianPppdm();
    } catch {
        Swal.fire('RALAT', 'GAGAL MENYEDIAKAN BORANG PENCAPAIAN TERTINGGI.', 'error');
    }
};

window.closeModalPppdmPencapaian = function() {
    const modal = document.getElementById('modalPppdmPencapaian');
    if (modal) modal.classList.add('hidden');
};

window.simpanPencapaianTertinggiPppdm = async function() {
    if (!isPppdmAdminUser() || pencapaianSubmitBusy) return;

    const tahunVal = parseInt(document.getElementById('selectTahunPencapaianPppdm')?.value || '', 10);
    const programIdVal = document.getElementById('selectProgramPencapaianPppdm')?.value || '';
    const kodSekolah = toUpperText(document.getElementById('selectSekolahPencapaianPppdm')?.value);
    const peringkat = toUpperText(document.getElementById('selectPeringkatPencapaianPppdm')?.value);
    const pencapaian = toUpperText(document.getElementById('inputPencapaianTertinggiPppdm')?.value);
    const pesertaInput = toUpperText(document.getElementById('inputPesertaPencapaianPppdm')?.value);
    const btn = document.getElementById('btnSimpanPencapaianPppdm');

    const selectedProg = pppdmProgramsList.find(p => String(p.id) === programIdVal);
    const namaProgram = selectedProg ? toUpperText(selectedProg.nama_program) : '';

    if (Number.isNaN(tahunVal) || !programIdVal || !namaProgram || !kodSekolah || !pencapaian) {
        Swal.fire('MAKLUMAT TIDAK LENGKAP', 'SILA PILIH TAHUN, PERTANDINGAN, SEKOLAH, PERINGKAT DAN PENCAPAIAN TERTINGGI.', 'warning');
        return;
    }

    if (!ALLOWED_PPPDM_PERINGKAT.includes(peringkat)) {
        Swal.fire('PERINGKAT TIDAK SAH', 'HANYA PENCAPAIAN PERINGKAT NEGERI DAN KEBANGSAAN SAHAJA DIREKODKAN.', 'warning');
        return;
    }

    const isParticipatingSchool = participatingSchoolsForPencapaian.some(s => toUpperText(s.kod_sekolah) === kodSekolah);
    if (!isParticipatingSchool) {
        Swal.fire('SEKOLAH TIDAK MENYERTAI', 'HANYA SEKOLAH YANG MENYERTAI PERTANDINGAN INI BOLEH DIREKODKAN PENCAPAIAN TERTINGGI.', 'warning');
        return;
    }

    const schoolObj = validSchoolsList.find(s => toUpperText(s.kod_sekolah) === kodSekolah);
    const namaSekolah = schoolObj ? toUpperText(schoolObj.nama_sekolah, kodSekolah) : kodSekolah;
    const namaPeserta = pesertaInput || namaSekolah;

    pencapaianSubmitBusy = true;
    if (btn) btn.disabled = true;

    try {
        const { error: penyertaanErr } = await db
            .from('smpid_pppdm_penyertaan')
            .upsert(
                [{
                    kod_sekolah: kodSekolah,
                    program_id: parseInt(programIdVal, 10),
                    tahun: tahunVal,
                    penyertaan: true
                }],
                { onConflict: 'kod_sekolah,program_id,tahun' }
            );

        if (penyertaanErr) throw penyertaanErr;

        await AchievementService.create({
            kod_sekolah: kodSekolah,
            kategori: 'SEKOLAH',
            nama_peserta: namaPeserta,
            nama_pertandingan: namaProgram,
            peringkat: peringkat,
            tahun: tahunVal,
            pencapaian: pencapaian,
            pautan_bukti: '',
            jenis_rekod: 'PERTANDINGAN',
            penyedia: 'PPPDM'
        });

        const inputPencapaianEl = document.getElementById('inputPencapaianTertinggiPppdm');
        const inputPesertaEl = document.getElementById('inputPesertaPencapaianPppdm');
        if (inputPencapaianEl) inputPencapaianEl.value = '';
        if (inputPesertaEl) inputPesertaEl.value = '';

        await fetchData();
        await window.onChangeFilterPencapaianPppdm();

        Swal.fire({
            icon: 'success',
            title: 'PENCAPAIAN DIREKODKAN',
            text: `${namaSekolah} • ${peringkat} (${pencapaian}). SUMBANGAN SEKOLAH KEKAL DIKIRA 1.`,
            timer: 1800,
            showConfirmButton: false
        });
    } catch (err) {
        Swal.fire('RALAT SIMPANAN', toUpperText(err && err.message, 'GAGAL MENYIMPAN REKOD PENCAPAIAN TERTINGGI.'), 'error');
    } finally {
        pencapaianSubmitBusy = false;
        if (btn) btn.disabled = false;
    }
};

window.padamPencapaianPppdm = async function(id) {
    if (!isPppdmAdminUser() || pencapaianSubmitBusy || !id) return;

    const confirmRes = await Swal.fire({
        title: 'PADAM REKOD PENCAPAIAN?',
        text: 'REKOD PENCAPAIAN INI AKAN DIPADAM, MANAKALA REKOD PENYERTAAN SEKOLAH KEKAL.',
        icon: 'warning',
        showCancelButton: true,
        confirmButtonColor: '#ef4444',
        confirmButtonText: 'YA, PADAM',
        cancelButtonText: 'BATAL'
    });

    if (!confirmRes || !confirmRes.isConfirmed) return;

    pencapaianSubmitBusy = true;
    try {
        await AchievementService.delete(id);
        await fetchData();
        await window.onChangeFilterPencapaianPppdm();

        Swal.fire({
            icon: 'success',
            title: 'REKOD DIPADAM',
            timer: 1200,
            showConfirmButton: false
        });
    } catch (err) {
        Swal.fire('RALAT', toUpperText(err && err.message, 'GAGAL MEMADAM REKOD PENCAPAIAN.'), 'error');
    } finally {
        pencapaianSubmitBusy = false;
    }
};

function canEditPencapaianRecord(rec) {
    if (!rec) return false;
    if (isPppdmAdminUser()) return true;
    const userKod = toUpperText(localStorage.getItem(APP_CONFIG.SESSION.USER_KOD));
    return Boolean(userKod && toUpperText(rec.kod_sekolah) === userKod);
}

function resolveSchoolDisplayName(kodSekolah) {
    const kodUpper = toUpperText(kodSekolah);
    if (!kodUpper) return '-';
    if (APP_CONFIG.PPD_MAPPING && APP_CONFIG.PPD_MAPPING[kodUpper]) {
        return `PPD ${toUpperText(APP_CONFIG.PPD_MAPPING[kodUpper])}`;
    }
    if (schoolMetaByKod[kodUpper] && schoolMetaByKod[kodUpper].nama_sekolah) {
        return schoolMetaByKod[kodUpper].nama_sekolah;
    }
    return kodUpper;
}

window.renderAllPencapaianTable = function() {
    const tbody = document.getElementById('tbodyAllPencapaianPppdm');
    if (!tbody) return;

    const programSet = getPppdmProgramNameSet();
    const yearScoped = allPencapaianRecords.filter(item => {
        if (Number(item && item.tahun) !== Number(yearCurrent)) return false;
        if (activeJenisFilter !== 'ALL') {
            const sType = getSchoolType(item.kod_sekolah);
            if (sType !== activeJenisFilter) return false;
        }
        return true;
    });

    const countInPppdm = yearScoped.filter(item => isRecordInPppdmProgramList(item, programSet)).length;
    const countOutsidePppdm = yearScoped.length - countInPppdm;

    const setTxt = (id, val) => {
        const el = document.getElementById(id);
        if (el) el.textContent = String(val);
    };
    setTxt('lbl-pencapaian-year', yearCurrent);
    setTxt('badgePencapaianYearTitle', yearCurrent);
    setTxt('kpi-all-pencapaian-total', yearScoped.length);
    setTxt('kpi-all-pencapaian-pppdm', countInPppdm);
    setTxt('kpi-all-pencapaian-luar', countOutsidePppdm);

    const statusFilter = document.getElementById('filterPencapaianStatusPppdm')?.value || 'ALL';
    const kategoriFilter = document.getElementById('filterPencapaianKategori')?.value || 'ALL';
    const searchKeyword = toUpperText(document.getElementById('searchPencapaianPppdm')?.value);

    const filtered = yearScoped.filter(item => {
        const inPppdm = isRecordInPppdmProgramList(item, programSet);
        if (statusFilter === 'PPPDM' && !inPppdm) return false;
        if (statusFilter === 'LUAR' && inPppdm) return false;

        if (kategoriFilter !== 'ALL' && toUpperText(item.kategori) !== kategoriFilter) {
            return false;
        }

        if (searchKeyword) {
            const namaSekolah = resolveSchoolDisplayName(item.kod_sekolah);
            const searchTarget = `${toUpperText(item.kod_sekolah)} ${namaSekolah} ${toUpperText(item.nama_peserta)} ${toUpperText(item.nama_pertandingan)} ${toUpperText(item.pencapaian)} ${toUpperText(item.peringkat)}`;
            if (!searchTarget.includes(searchKeyword)) {
                return false;
            }
        }
        return true;
    });

    filteredAllPencapaianForCSV = filtered;
    clearElement(tbody);

    if (filtered.length === 0) {
        const emptyTr = document.createElement('tr');
        const emptyTd = document.createElement('td');
        emptyTd.colSpan = 8;
        emptyTd.className = 'p-8 text-center text-slate-400 font-bold text-xs italic';
        emptyTd.textContent = `TIADA REKOD PENCAPAIAN DITEMUI BAGI TAHUN ${yearCurrent}.`;
        emptyTr.appendChild(emptyTd);
        tbody.appendChild(emptyTr);
        return;
    }

    const fragment = document.createDocumentFragment();
    filtered.forEach((item, index) => {
        const inPppdm = isRecordInPppdmProgramList(item, programSet);
        const kodUpper = toUpperText(item.kod_sekolah);
        const namaSekolah = resolveSchoolDisplayName(kodUpper);
        const kategoriUpper = toUpperText(item.kategori, '-');
        const jenisUpper = toUpperText(item.jenis_rekod, 'PERTANDINGAN');
        const peringkatUpper = toUpperText(item.peringkat, '-');
        const pencapaianUpper = toUpperText(item.pencapaian, '-');

        const tr = document.createElement('tr');
        tr.className = inPppdm
            ? 'hover:bg-indigo-50/40 transition border-b border-slate-100'
            : 'bg-amber-50/20 hover:bg-amber-50/50 transition border-b border-slate-100';

        const tdBil = document.createElement('td');
        tdBil.className = 'px-4 py-3 text-center text-xs font-bold text-slate-400';
        tdBil.textContent = String(index + 1);

        const tdSekolah = document.createElement('td');
        tdSekolah.className = 'px-4 py-3';
        const kodDiv = document.createElement('div');
        kodDiv.className = 'font-mono text-[11px] font-black text-indigo-600';
        kodDiv.textContent = kodUpper;
        const sekDiv = document.createElement('div');
        sekDiv.className = 'text-xs font-bold text-slate-800 leading-snug';
        sekDiv.textContent = namaSekolah;
        tdSekolah.appendChild(kodDiv);
        tdSekolah.appendChild(sekDiv);

        const tdPeserta = document.createElement('td');
        tdPeserta.className = 'px-4 py-3';
        const katBadge = document.createElement('span');
        katBadge.className = 'inline-block px-2 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200 text-[9px] font-black mb-1';
        katBadge.textContent = kategoriUpper;
        const pesertaDiv = document.createElement('div');
        pesertaDiv.className = 'text-xs font-bold text-slate-800 leading-snug';
        pesertaDiv.textContent = toUpperText(item.nama_peserta, '-');
        tdPeserta.appendChild(katBadge);
        tdPeserta.appendChild(pesertaDiv);
        if (item.jawatan) {
            const jawSpan = document.createElement('span');
            jawSpan.className = 'inline-block mt-0.5 text-[9px] font-semibold text-slate-500';
            jawSpan.textContent = toUpperText(item.jawatan);
            tdPeserta.appendChild(jawSpan);
        }

        const tdProgram = document.createElement('td');
        tdProgram.className = 'px-4 py-3';
        const tagRow = document.createElement('div');
        tagRow.className = 'flex flex-wrap items-center gap-1 mb-1';

        const statusSpan = document.createElement('span');
        statusSpan.className = inPppdm
            ? 'px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-700 border border-emerald-200 text-[9px] font-black'
            : 'px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 border border-amber-200 text-[9px] font-black';
        statusSpan.textContent = inPppdm ? 'PPPDM' : 'LUAR PPPDM';

        const jenisSpan = document.createElement('span');
        jenisSpan.className = jenisUpper === 'PENSIJILAN'
            ? 'px-1.5 py-0.5 rounded bg-purple-50 text-purple-700 border border-purple-200 text-[9px] font-black'
            : 'px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-200 text-[9px] font-black';
        jenisSpan.textContent = jenisUpper === 'PENSIJILAN' ? 'SIJIL' : 'PROG';

        tagRow.appendChild(statusSpan);
        tagRow.appendChild(jenisSpan);
        tdProgram.appendChild(tagRow);

        const progDiv = document.createElement('div');
        progDiv.className = 'text-xs font-bold text-slate-800 leading-snug';
        progDiv.textContent = toUpperText(item.nama_pertandingan, '-');
        tdProgram.appendChild(progDiv);

        if (jenisUpper === 'PENSIJILAN' && item.penyedia) {
            const penyediaDiv = document.createElement('div');
            penyediaDiv.className = 'text-[9px] font-bold text-slate-400 mt-0.5';
            penyediaDiv.textContent = `PENYEDIA: ${toUpperText(item.penyedia)}`;
            tdProgram.appendChild(penyediaDiv);
        }

        const tdPeringkat = document.createElement('td');
        tdPeringkat.className = 'px-4 py-3 text-center';
        const lvlBadge = document.createElement('span');
        lvlBadge.className = peringkatUpper === 'KEBANGSAAN' || peringkatUpper === 'ANTARABANGSA'
            ? 'inline-block px-2 py-0.5 rounded bg-purple-100 text-purple-700 border border-purple-200 text-[10px] font-black'
            : 'inline-block px-2 py-0.5 rounded bg-blue-100 text-blue-700 border border-blue-200 text-[10px] font-black';
        lvlBadge.textContent = peringkatUpper;
        tdPeringkat.appendChild(lvlBadge);

        const tdPencapaian = document.createElement('td');
        tdPencapaian.className = 'px-4 py-3 text-center font-black text-xs text-slate-700';
        tdPencapaian.textContent = pencapaianUpper;

        const tdBukti = document.createElement('td');
        tdBukti.className = 'px-4 py-3 text-center';
        const safeUrl = sanitizeExternalUrl(item.pautan_bukti);
        if (safeUrl) {
            const linkEl = document.createElement('a');
            linkEl.href = safeUrl;
            linkEl.target = '_blank';
            linkEl.rel = 'noopener noreferrer';
            linkEl.className = 'min-w-[40px] min-h-[40px] inline-flex items-center justify-center rounded-lg bg-blue-50 hover:bg-blue-600 text-blue-600 hover:text-white border border-blue-200 transition';
            linkEl.title = 'LIHAT BUKTI';
            const icon = document.createElement('i');
            icon.className = 'fas fa-external-link-alt text-xs';
            linkEl.appendChild(icon);
            tdBukti.appendChild(linkEl);
        } else {
            const noSpan = document.createElement('span');
            noSpan.className = 'text-xs font-bold text-slate-300';
            noSpan.textContent = '-';
            tdBukti.appendChild(noSpan);
        }

        const tdAksi = document.createElement('td');
        tdAksi.className = 'px-4 py-3 text-center';
        const btnWrap = document.createElement('div');
        btnWrap.className = 'inline-flex items-center justify-center gap-1.5';

        if (canEditPencapaianRecord(item)) {
            const editBtn = document.createElement('button');
            editBtn.type = 'button';
            editBtn.className = 'min-w-[40px] min-h-[40px] inline-flex items-center justify-center rounded-lg bg-amber-50 hover:bg-amber-500 text-amber-700 hover:text-slate-950 border border-amber-200 transition';
            editBtn.title = 'EDIT REKOD';
            const editIcon = document.createElement('i');
            editIcon.className = 'fas fa-edit text-xs';
            editBtn.appendChild(editIcon);
            editBtn.addEventListener('click', () => {
                window.openModalEditPencapaianPppdm(item.id);
            });
            btnWrap.appendChild(editBtn);
        }

        if (isPppdmAdminUser()) {
            const delBtn = document.createElement('button');
            delBtn.type = 'button';
            delBtn.className = 'min-w-[40px] min-h-[40px] inline-flex items-center justify-center rounded-lg bg-red-50 hover:bg-red-500 text-red-600 hover:text-white border border-red-200 transition';
            delBtn.title = 'PADAM REKOD';
            const delIcon = document.createElement('i');
            delIcon.className = 'fas fa-trash-alt text-xs';
            delBtn.appendChild(delIcon);
            delBtn.addEventListener('click', () => {
                window.padamRekodPencapaianKeseluruhan(item.id);
            });
            btnWrap.appendChild(delBtn);
        }

        if (btnWrap.childNodes.length === 0) {
            const viewOnlySpan = document.createElement('span');
            viewOnlySpan.className = 'text-[10px] font-bold text-slate-300';
            viewOnlySpan.textContent = '-';
            tdAksi.appendChild(viewOnlySpan);
        } else {
            tdAksi.appendChild(btnWrap);
        }

        tr.appendChild(tdBil);
        tr.appendChild(tdSekolah);
        tr.appendChild(tdPeserta);
        tr.appendChild(tdProgram);
        tr.appendChild(tdPeringkat);
        tr.appendChild(tdPencapaian);
        tr.appendChild(tdBukti);
        tr.appendChild(tdAksi);
        fragment.appendChild(tr);
    });

    tbody.appendChild(fragment);
};

window.downloadAllPencapaianCSV = function() {
    if (!filteredAllPencapaianForCSV || filteredAllPencapaianForCSV.length === 0) {
        Swal.fire('TIADA DATA', `TIADA REKOD PENCAPAIAN UNTUK DIEKSPORT BAGI TAHUN ${yearCurrent}.`, 'info');
        return;
    }

    const programSet = getPppdmProgramNameSet();
    let csvContent = 'BIL,KOD SEKOLAH,NAMA SEKOLAH,STATUS PPPDM,JENIS REKOD,KATEGORI,NAMA PESERTA,JAWATAN,PERTANDINGAN / PROGRAM,PENYEDIA,PERINGKAT,PENCAPAIAN,TAHUN,PAUTAN BUKTI\n';

    filteredAllPencapaianForCSV.forEach((item, idx) => {
        const clean = str => `"${toUpperText(str).replace(/"/g, '""')}"`;
        const cleanRaw = str => `"${String(str ?? '').trim().replace(/"/g, '""')}"`;
        const inPppdm = isRecordInPppdmProgramList(item, programSet) ? 'DALAM SENARAI PPPDM' : 'LUAR SENARAI PPPDM';
        const namaSekolah = resolveSchoolDisplayName(item.kod_sekolah);

        const row = [
            idx + 1,
            clean(item.kod_sekolah),
            clean(namaSekolah),
            clean(inPppdm),
            clean(item.jenis_rekod || 'PERTANDINGAN'),
            clean(item.kategori),
            clean(item.nama_peserta),
            clean(item.jawatan || '-'),
            clean(item.nama_pertandingan),
            clean(item.penyedia || '-'),
            clean(item.peringkat),
            clean(item.pencapaian),
            Number(item.tahun) || yearCurrent,
            cleanRaw(item.pautan_bukti || '')
        ];
        csvContent += row.join(',') + '\n';
    });

    const blob = new Blob(['\uFEFF' + csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    try {
        const link = document.createElement('a');
        link.href = url;
        link.download = `Rekod_Keseluruhan_Pencapaian_${yearCurrent}_${new Date().toISOString().slice(0, 10)}.csv`;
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

function populateEditProgramDatalist() {
    const datalist = document.getElementById('datalistProgramPppdmEdit');
    if (!datalist) return;
    clearElement(datalist);

    const fragment = document.createDocumentFragment();
    const seen = new Set();
    (pppdmProgramsList || []).forEach(prog => {
        const nama = toUpperText(prog && prog.nama_program);
        if (!nama || seen.has(nama)) return;
        seen.add(nama);
        const opt = document.createElement('option');
        opt.value = nama;
        fragment.appendChild(opt);
    });
    datalist.appendChild(fragment);
}

function populateEditSekolahDropdown(selectedKod = '') {
    const select = document.getElementById('editPppdmKodSekolah');
    if (!select) return;
    clearElement(select);

    const fragment = document.createDocumentFragment();
    const seen = new Set();

    if (APP_CONFIG.PPD_MAPPING) {
        Object.entries(APP_CONFIG.PPD_MAPPING).forEach(([kod, nama]) => {
            const kodUpper = toUpperText(kod);
            const opt = document.createElement('option');
            opt.value = kodUpper;
            opt.textContent = `${kodUpper} - PPD ${toUpperText(nama)}`;
            fragment.appendChild(opt);
            seen.add(kodUpper);
        });
    }

    (validSchoolsList || []).forEach(s => {
        const kodUpper = toUpperText(s.kod_sekolah);
        if (!kodUpper || seen.has(kodUpper)) return;
        const opt = document.createElement('option');
        opt.value = kodUpper;
        opt.textContent = `${kodUpper} - ${toUpperText(s.nama_sekolah, kodUpper)}`;
        fragment.appendChild(opt);
        seen.add(kodUpper);
    });

    const targetKod = toUpperText(selectedKod);
    if (targetKod && !seen.has(targetKod)) {
        const extraOpt = document.createElement('option');
        extraOpt.value = targetKod;
        extraOpt.textContent = `${targetKod} - ${resolveSchoolDisplayName(targetKod)}`;
        fragment.appendChild(extraOpt);
    }

    select.appendChild(fragment);
    if (targetKod) {
        select.value = targetKod;
    }
}

window.openModalEditPencapaianPppdm = function(id) {
    const item = allPencapaianRecords.find(r => String(r.id) === String(id));
    if (!item) return;

    if (!canEditPencapaianRecord(item)) {
        Swal.fire('AKSES DITOLAK', 'ANDA TIDAK MEMPUNYAI KEBENARAN UNTUK MENGEDIT REKOD INI.', 'error');
        return;
    }

    populateEditSekolahDropdown(item.kod_sekolah);
    populateEditProgramDatalist();
    populateDropdown('editPppdmJawatan', 'JAWATAN', item.jawatan);
    populateDropdown('editPppdmPeringkat', 'PERINGKAT', item.peringkat);
    populateDropdown('editPppdmPenyedia', 'PENYEDIA', item.penyedia);
    populateDropdown('editPppdmTahun', 'TAHUN', item.tahun);

    const tahunSelect = document.getElementById('editPppdmTahun');
    if (tahunSelect && item.tahun) {
        const yrStr = String(item.tahun);
        const exists = Array.from(tahunSelect.options).some(opt => opt.value === yrStr);
        if (!exists) {
            const opt = document.createElement('option');
            opt.value = yrStr;
            opt.textContent = yrStr;
            tahunSelect.appendChild(opt);
        }
        tahunSelect.value = yrStr;
    }

    document.getElementById('editPppdmIdPencapaian').value = String(item.id);
    document.getElementById('editPppdmKategori').value = toUpperText(item.kategori, 'MURID');
    document.getElementById('editPppdmNamaPeserta').value = toUpperText(item.nama_peserta);
    document.getElementById('editPppdmNamaProgram').value = toUpperText(item.nama_pertandingan);
    document.getElementById('editPppdmPencapaian').value = toUpperText(item.pencapaian);
    document.getElementById('editPppdmPautanBukti').value = item.pautan_bukti ? String(item.pautan_bukti).trim() : '';

    const fileInput = document.getElementById('editPppdmInputFile');
    if (fileInput) fileInput.value = '';

    const proofLink = document.getElementById('currentProofLinkPppdmEdit');
    if (proofLink) {
        const safeProof = sanitizeExternalUrl(item.pautan_bukti);
        if (safeProof) {
            proofLink.href = safeProof;
            proofLink.classList.remove('pointer-events-none', 'opacity-40');
        } else {
            proofLink.href = '#';
            proofLink.classList.add('pointer-events-none', 'opacity-40');
        }
    }

    const radPensijilan = document.getElementById('editPppdmRadioPensijilan');
    const radPertandingan = document.getElementById('editPppdmRadioPertandingan');
    if (toUpperText(item.jenis_rekod) === 'PENSIJILAN') {
        if (radPensijilan) radPensijilan.checked = true;
    } else if (radPertandingan) {
        radPertandingan.checked = true;
    }

    window.toggleEditPppdmKategori();
    window.toggleEditPppdmJenis();

    const modal = document.getElementById('modalEditPencapaianPppdm');
    if (modal) modal.classList.remove('hidden');
};

window.closeModalEditPencapaianPppdm = function() {
    const modal = document.getElementById('modalEditPencapaianPppdm');
    if (modal) modal.classList.add('hidden');
};

window.toggleEditPppdmKategori = function() {
    const kategori = toUpperText(document.getElementById('editPppdmKategori')?.value);
    const divJawatan = document.getElementById('divEditPppdmJawatan');
    if (!divJawatan) return;
    if (kategori === 'GURU') {
        divJawatan.classList.remove('hidden');
    } else {
        divJawatan.classList.add('hidden');
    }
};

window.toggleEditPppdmJenis = function() {
    const jenisInput = document.querySelector('input[name="editPppdmRadioJenis"]:checked');
    if (!jenisInput) return;
    const jenis = toUpperText(jenisInput.value);

    const divPenyedia = document.getElementById('divEditPppdmPenyedia');
    const colPeringkat = document.getElementById('divEditPppdmColPeringkat');
    const lblProg = document.getElementById('lblEditPppdmProgram');
    const lblPenc = document.getElementById('lblEditPppdmPencapaian');

    if (jenis === 'PENSIJILAN') {
        if (divPenyedia) divPenyedia.classList.remove('hidden');
        if (colPeringkat) colPeringkat.classList.add('hidden');
        if (lblProg) lblProg.textContent = 'NAMA SIJIL / PROGRAM';
        if (lblPenc) lblPenc.textContent = 'TAHAP / SKOR';
    } else {
        if (divPenyedia) divPenyedia.classList.add('hidden');
        if (colPeringkat) colPeringkat.classList.remove('hidden');
        if (lblProg) lblProg.textContent = 'NAMA PERTANDINGAN / PROGRAM';
        if (lblPenc) lblPenc.textContent = 'PENCAPAIAN';
    }
};

window.simpanEditPencapaianPppdm = async function() {
    if (editPencapaianSubmitBusy) return;

    const id = document.getElementById('editPppdmIdPencapaian')?.value || '';
    const existingItem = allPencapaianRecords.find(r => String(r.id) === String(id));
    if (!id || !existingItem || !canEditPencapaianRecord(existingItem)) {
        return;
    }

    const jenisInput = document.querySelector('input[name="editPppdmRadioJenis"]:checked');
    const jenis = jenisInput ? toUpperText(jenisInput.value) : 'PERTANDINGAN';
    const kodSekolah = toUpperText(document.getElementById('editPppdmKodSekolah')?.value);
    const kategori = toUpperText(document.getElementById('editPppdmKategori')?.value);
    const namaPeserta = toUpperText(document.getElementById('editPppdmNamaPeserta')?.value);
    const namaProgram = toUpperText(document.getElementById('editPppdmNamaProgram')?.value);
    const tahun = parseInt(document.getElementById('editPppdmTahun')?.value || '', 10);
    const pencapaian = toUpperText(document.getElementById('editPppdmPencapaian')?.value);
    const manualUrl = (document.getElementById('editPppdmPautanBukti')?.value || '').trim();
    const fileInput = document.getElementById('editPppdmInputFile');
    const file = fileInput && fileInput.files ? fileInput.files[0] : null;
    const btn = document.getElementById('btnSimpanEditPppdmPencapaian');

    if (!kodSekolah || !kategori || !namaPeserta || !namaProgram || Number.isNaN(tahun) || !pencapaian) {
        Swal.fire('MAKLUMAT TIDAK LENGKAP', 'SILA LENGKAPKAN SEMUA RUANGAN WAJIB SEBELUM MENYIMPAN.', 'warning');
        return;
    }

    const maxMb = APP_CONFIG && APP_CONFIG.UPLOADS && typeof APP_CONFIG.UPLOADS.MAX_FILE_SIZE_MB === 'number'
        ? APP_CONFIG.UPLOADS.MAX_FILE_SIZE_MB
        : 5;

    if (file && file.size > maxMb * 1024 * 1024) {
        Swal.fire('FAIL TERLALU BESAR', `MAKSIMUM SAIZ FAIL ADALAH ${maxMb}MB.`, 'warning');
        return;
    }

    editPencapaianSubmitBusy = true;
    if (btn) btn.disabled = true;
    if (typeof toggleLoading === 'function') toggleLoading(true);

    try {
        let finalProofUrl = manualUrl;
        if (file) {
            finalProofUrl = await uploadFileToDrive(file);
        }

        const payload = {
            kod_sekolah: kodSekolah,
            kategori: kategori,
            nama_peserta: namaPeserta,
            nama_pertandingan: namaProgram,
            tahun: tahun,
            pencapaian: pencapaian,
            pautan_bukti: finalProofUrl,
            jenis_rekod: jenis
        };

        if (kategori === 'GURU') {
            payload.jawatan = toUpperText(document.getElementById('editPppdmJawatan')?.value) || null;
        } else {
            payload.jawatan = null;
        }

        if (jenis === 'PENSIJILAN') {
            payload.penyedia = toUpperText(document.getElementById('editPppdmPenyedia')?.value) || 'LAIN-LAIN';
            payload.peringkat = 'ANTARABANGSA';
        } else {
            payload.peringkat = toUpperText(document.getElementById('editPppdmPeringkat')?.value) || 'NEGERI';
            payload.penyedia = existingItem.penyedia || 'LAIN-LAIN';
        }

        await AchievementService.update(id, payload);
        if (typeof toggleLoading === 'function') toggleLoading(false);

        window.closeModalEditPencapaianPppdm();
        await fetchData();

        Swal.fire({
            icon: 'success',
            title: 'REKOD DIKEMAS KINI',
            text: 'PERUBAHAN REKOD PENCAPAIAN TELAH BERJAYA DISIMPAN.',
            timer: 1500,
            showConfirmButton: false
        });
    } catch (err) {
        if (typeof toggleLoading === 'function') toggleLoading(false);
        Swal.fire('RALAT KEMAS KINI', toUpperText(err && err.message, 'GAGAL MENGEMAS KINI REKOD PENCAPAIAN.'), 'error');
    } finally {
        editPencapaianSubmitBusy = false;
        if (btn) btn.disabled = false;
    }
};

window.padamRekodPencapaianKeseluruhan = async function(id) {
    if (!isPppdmAdminUser() || pencapaianSubmitBusy || !id) return;

    const confirmRes = await Swal.fire({
        title: 'PADAM REKOD PENCAPAIAN?',
        text: 'TINDAKAN INI AKAN MEMADAM REKOD INI SECARA KEKAL DARIPADA PANGKALAN DATA.',
        icon: 'warning',
        showCancelButton: true,
        confirmButtonColor: '#ef4444',
        confirmButtonText: 'YA, PADAM',
        cancelButtonText: 'BATAL'
    });

    if (!confirmRes || !confirmRes.isConfirmed) return;

    pencapaianSubmitBusy = true;
    try {
        await AchievementService.delete(id);
        await fetchData();

        Swal.fire({
            icon: 'success',
            title: 'REKOD DIPADAM',
            timer: 1200,
            showConfirmButton: false
        });
    } catch (err) {
        Swal.fire('RALAT', toUpperText(err && err.message, 'GAGAL MEMADAM REKOD PENCAPAIAN.'), 'error');
    } finally {
        pencapaianSubmitBusy = false;
    }
};