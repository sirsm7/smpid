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
let schoolMetaByKod = {};

let activeCardFilter = 'ALL';
let activeJenisFilter = 'ALL';
let activeAnalisaDaerahFilter = 'ALL';
let activeProgramDaerahFilter = 'ALL';
let activePencapaianDaerahFilter = 'ALL';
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
let editProgramSubmitBusy = false;
let selectedPppdmPencapaianIds = new Set();
let bulkEditPencapaianSubmitBusy = false;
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
    return toUpperText(schoolDaerahMap[kod] || schoolDaerahMap[toUpperText(kod)], 'TIADA REKOD');
}

async function fetchData() {
    try {
        await envReady;
        db = (await initDatabaseClient()) || getDatabaseClient();
        if (!db) {
            throw new Error("Klien pangkalan data gagal dimulakan.");
        }

        const [resAnalisa, resSekolah, resPenyertaan, resProgram] = await Promise.all([
            db.from('view_smpid_pppdm_analisa').select('*'),
            db.from('smpid_sekolah_data').select('kod_sekolah, nama_sekolah, jenis_sekolah, daerah, parlimen'),
            db.from('smpid_pppdm_penyertaan')
                .select('id, kod_sekolah, program_id, tahun, penyertaan, peringkat, pencapaian, nama_peserta, created_at')
                .eq('penyertaan', true)
                .order('created_at', { ascending: false }),
            db.from('smpid_pppdm_program')
                .select('id, kod_program, nama_program, kategori, status_aktif')
                .order('id', { ascending: false })
        ]);

        if (resAnalisa.error) throw resAnalisa.error;
        if (resSekolah.error) throw resSekolah.error;
        if (resPenyertaan.error) throw resPenyertaan.error;
        if (resProgram.error) throw resProgram.error;

        let sekolahDataRaw = resSekolah.data;
        let analisaDataRaw = resAnalisa.data;
        let penyertaanRawList = Array.isArray(resPenyertaan.data) ? resPenyertaan.data : [];
        pppdmProgramsList = Array.isArray(resProgram.data) ? resProgram.data : [];
        renderAdminProgramTable();
        populateProgramSelectDropdown();
        populatePencapaianProgramFilter();

        const userRole = localStorage.getItem(APP_CONFIG.SESSION.USER_ROLE);
        const userKod = localStorage.getItem(APP_CONFIG.SESSION.USER_KOD);

        if (['ADMIN', 'PPD_UNIT'].includes(userRole) && userKod && APP_CONFIG.PPD_MAPPING && APP_CONFIG.PPD_MAPPING[userKod]) {
            const daerahDibenarkan = APP_CONFIG.PPD_MAPPING[userKod];
            
            sekolahDataRaw = sekolahDataRaw.filter(s => s.daerah === daerahDibenarkan || s.kod_sekolah === userKod);
            const validSchoolCodes = sekolahDataRaw.map(s => s.kod_sekolah);
            analisaDataRaw = analisaDataRaw.filter(a => validSchoolCodes.includes(a.kod_sekolah));
            penyertaanRawList = penyertaanRawList.filter(p => validSchoolCodes.includes(p.kod_sekolah));
        }

        const programById = new Map(pppdmProgramsList.map(p => [Number(p.id), p]));
        allPencapaianRecords = penyertaanRawList
            .filter(row => row && programById.has(Number(row.program_id)))
            .map(row => {
                const prog = programById.get(Number(row.program_id));
                const rawPeringkat = toUpperText(row.peringkat, 'PENYERTAAN');
                const normalizedPeringkat = ALLOWED_PPPDM_PERINGKAT.includes(rawPeringkat) ? rawPeringkat : 'PENYERTAAN';
                return {
                    id: row.id,
                    kod_sekolah: toUpperText(row.kod_sekolah),
                    program_id: Number(row.program_id),
                    nama_program: toUpperText(prog.nama_program),
                    tahun: Number(row.tahun),
                    penyertaan: row.penyertaan !== false,
                    peringkat: normalizedPeringkat,
                    pencapaian: toUpperText(row.pencapaian),
                    nama_peserta: toUpperText(row.nama_peserta)
                };
            });

        pencapaianRawList = allPencapaianRecords.filter(
            item => ALLOWED_PPPDM_PERINGKAT.includes(item.peringkat) && Boolean(item.pencapaian)
        );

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

function syncActiveYearToRecord(targetYear) {
    const parsedYear = parseInt(targetYear, 10);
    if (Number.isNaN(parsedYear) || parsedYear <= 0) return;
    hasUserSelectedYear = true;
    yearCurrent = parsedYear;
    yearPrev = yearCurrent - 1;
    if (!availableYears.includes(parsedYear)) {
        availableYears = [...availableYears, parsedYear].sort((a, b) => b - a);
    }
}

function processData(rawData) {
    processedSchools = {};
    const senaraiKodPPD = APP_CONFIG.PPD_MAPPING ? Object.keys(APP_CONFIG.PPD_MAPPING) : ['M010', 'M020', 'M030'];
    const uniqueParticipationKeys = new Set();

    (validSchoolsList || []).forEach(s => {
        const kodInit = toUpperText(s && s.kod_sekolah);
        if (!kodInit || senaraiKodPPD.includes(kodInit)) return;
        if (!processedSchools[kodInit]) {
            processedSchools[kodInit] = {
                kod: kodInit,
                nama: toUpperText(s.nama_sekolah, kodInit),
                parlimen: toUpperText(s.parlimen, 'LAIN-LAIN'),
                type: getSchoolType(kodInit),
                daerah: toUpperText(getSchoolDaerah(kodInit), 'TIADA REKOD'),
                scores: {},
                activities: [],
                achievementsByYear: {},
                achievements: []
            };
            processedSchools[kodInit].scores[yearCurrent] = 0;
            processedSchools[kodInit].scores[yearPrev] = 0;
        }
    });
    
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
        if (!ALLOWED_PPPDM_PERINGKAT.includes(peringkatUpper) || !item.pencapaian) return;

        const yr = Number(item.tahun);
        const entry = {
            id: item.id,
            kod_sekolah: kod,
            tahun: yr,
            program: toUpperText(item.nama_program),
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
    const filterConfigs = [
        { id: 'filterDaerah', getState: () => activeAnalisaDaerahFilter, setState: val => { activeAnalisaDaerahFilter = val; } },
        { id: 'filterProgramDaerah', getState: () => activeProgramDaerahFilter, setState: val => { activeProgramDaerahFilter = val; } },
        { id: 'filterPencapaianDaerah', getState: () => activePencapaianDaerahFilter, setState: val => { activePencapaianDaerahFilter = val; } }
    ];

    const userRole = localStorage.getItem(APP_CONFIG.SESSION.USER_ROLE);
    const canSelectAllDaerah = ['SUPER_ADMIN', 'JPNMEL'].includes(userRole);

    const daerahSet = new Set();
    if (APP_CONFIG.PPD_MAPPING) {
        Object.values(APP_CONFIG.PPD_MAPPING).forEach(d => {
            const normalized = toUpperText(d);
            if (normalized) daerahSet.add(normalized);
        });
    }
    globalData.forEach(s => {
        const normalized = toUpperText(s && s.daerah);
        if (normalized && normalized !== 'TIADA REKOD') {
            daerahSet.add(normalized);
        }
    });
    const uniqueDaerahs = [...daerahSet].sort();

    filterConfigs.forEach(cfg => {
        const select = document.getElementById(cfg.id);
        if (!select) return;

        if (canSelectAllDaerah) {
            select.classList.remove('hidden');
            clearElement(select);
            const fragment = document.createDocumentFragment();
            const defaultOpt = document.createElement('option');
            defaultOpt.value = 'ALL';
            defaultOpt.textContent = 'SEMUA DAERAH';
            fragment.appendChild(defaultOpt);

            uniqueDaerahs.forEach(d => {
                const opt = document.createElement('option');
                opt.value = d;
                opt.textContent = d;
                fragment.appendChild(opt);
            });
            select.appendChild(fragment);

            const savedVal = toUpperText(cfg.getState(), 'ALL');
            const validVal = savedVal !== 'ALL' && uniqueDaerahs.includes(savedVal) ? savedVal : 'ALL';
            cfg.setState(validVal);
            select.value = validVal;
        } else {
            cfg.setState('ALL');
            select.value = 'ALL';
            select.classList.add('hidden');
        }
    });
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
    const daerahFilter = toUpperText(document.getElementById('filterDaerah')?.value, 'ALL');

    if (daerahFilter !== activeAnalisaDaerahFilter) {
        activeAnalisaDaerahFilter = daerahFilter;
        activeProgramDaerahFilter = daerahFilter;
        activePencapaianDaerahFilter = daerahFilter;

        const progDaerahSelect = document.getElementById('filterProgramDaerah');
        if (progDaerahSelect && progDaerahSelect.value !== daerahFilter) {
            progDaerahSelect.value = daerahFilter;
        }

        const pencapaianDaerahSelect = document.getElementById('filterPencapaianDaerah');
        if (pencapaianDaerahSelect && pencapaianDaerahSelect.value !== daerahFilter) {
            pencapaianDaerahSelect.value = daerahFilter;
        }
    }

    let baseFiltered = [...globalData];

    if (daerahFilter !== 'ALL') {
        baseFiltered = baseFiltered.filter(s => toUpperText(s.daerah) === daerahFilter);
    }
    if (parlimenFilter !== 'ALL') {
        baseFiltered = baseFiltered.filter(s => s.parlimen === parlimenFilter);
    }
    if (activeJenisFilter !== 'ALL') {
        baseFiltered = baseFiltered.filter(s => s.type === activeJenisFilter);
    }

    updateKPICards(baseFiltered);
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
        tdKod.className = 'px-6 py-3 font-mono text-xs font-bold text-slate-500 group-hover:text-indigo-600 cell-code cell-nowrap';
        tdKod.textContent = toUpperText(s.kod);

        const tdNama = document.createElement('td');
        tdNama.className = 'px-6 py-3 font-bold text-slate-700 text-xs md:text-sm cell-multiword school-name-wrap';
        const namaSpan = document.createElement('div');
        namaSpan.className = 'cell-multiword school-name-wrap leading-snug';
        namaSpan.textContent = toUpperText(s.nama, '-');
        tdNama.appendChild(namaSpan);

        const metaDiv = document.createElement('div');
        metaDiv.className = 'flex items-center gap-2 mt-0.5';
        const parlimenSpan = document.createElement('span');
        parlimenSpan.className = 'text-[9px] text-slate-400 uppercase tracking-wide font-semibold';
        parlimenSpan.textContent = toUpperText(s.parlimen);
        const typeSpan = document.createElement('span');
        typeSpan.className = 'text-[9px] px-1.5 py-0.5 rounded border border-slate-200 bg-slate-50 text-slate-500 font-bold badge-nowrap';
        typeSpan.textContent = toUpperText(s.type);
        metaDiv.appendChild(parlimenSpan);
        metaDiv.appendChild(typeSpan);
        tdNama.appendChild(metaDiv);

        const tdCurr = document.createElement('td');
        tdCurr.className = 'px-6 py-3 text-center font-black text-green-600 border-x border-slate-100 text-sm cell-nowrap';
        tdCurr.textContent = String(sCurr);

        const tdPrev = document.createElement('td');
        tdPrev.className = 'px-6 py-3 text-center font-bold text-slate-400 text-sm cell-nowrap';
        tdPrev.textContent = String(sPrev);

        const tdHighest = document.createElement('td');
        tdHighest.className = 'px-6 py-3 text-center bg-amber-50/20 border-r border-slate-100 cell-multiword';
        const yearAchievements = (s.achievementsByYear && s.achievementsByYear[yearCurrent]) || [];
        const topAchievement = yearAchievements.length > 0 ? yearAchievements[0] : null;

        if (topAchievement) {
            const achWrap = document.createElement('div');
            achWrap.className = 'inline-flex flex-col items-center gap-1 max-w-[200px]';

            const badgeRow = document.createElement('div');
            badgeRow.className = 'inline-flex flex-wrap items-center justify-center gap-1';

            const levelSpan = document.createElement('span');
            levelSpan.className = topAchievement.peringkat === 'KEBANGSAAN'
                ? 'px-1.5 py-0.5 rounded bg-purple-100 text-purple-700 border border-purple-200 text-[9px] font-black badge-nowrap'
                : 'px-1.5 py-0.5 rounded bg-blue-100 text-blue-700 border border-blue-200 text-[9px] font-black badge-nowrap';
            levelSpan.textContent = topAchievement.peringkat;

            const awardSpan = document.createElement('span');
            awardSpan.className = 'px-2 py-0.5 rounded bg-amber-100 text-amber-800 border border-amber-300 text-[10px] font-black badge-nowrap';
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
        tdTrend.className = 'px-6 py-3 text-center cell-nowrap';
        const badge = document.createElement('span');
        
        if (sCurr === 0 && sPrev === 0) {
            badge.className = 'inline-flex items-center gap-1 bg-red-50 text-red-600 text-[10px] px-2 py-1 rounded font-bold border border-red-100 badge-nowrap';
            badge.textContent = 'SIFAR';
        } else if (sCurr === 0 && sPrev > 0) {
            badge.className = 'inline-flex items-center gap-1 bg-red-50 text-red-600 text-[10px] px-2 py-1 rounded font-bold border border-red-100 badge-nowrap';
            badge.textContent = `SIFAR ${yearCurrent}`;
        } else if (sCurr > sPrev) {
            badge.className = 'inline-flex items-center gap-1 bg-green-50 text-green-700 text-[10px] px-2 py-1 rounded font-bold border border-green-200 badge-nowrap';
            const upIcon = document.createElement('i');
            upIcon.className = 'fas fa-arrow-up';
            badge.appendChild(upIcon);
            badge.appendChild(document.createTextNode(' NAIK'));
        } else if (sCurr < sPrev) {
            badge.className = 'inline-flex items-center gap-1 bg-orange-50 text-orange-600 text-[10px] px-2 py-1 rounded font-bold border border-orange-200 badge-nowrap';
            const downIcon = document.createElement('i');
            downIcon.className = 'fas fa-arrow-down';
            badge.appendChild(downIcon);
            badge.appendChild(document.createTextNode(' TURUN'));
        } else {
            badge.className = 'inline-flex items-center gap-1 bg-slate-50 text-slate-500 text-[10px] px-2 py-1 rounded font-bold border border-slate-200 badge-nowrap';
            badge.textContent = 'KEKAL';
        }
        tdTrend.appendChild(badge);

        const tdAction = document.createElement('td');
        tdAction.className = 'px-6 py-3 text-center cell-nowrap';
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

function getProgramFilteredSchools() {
    let list = [...globalData];
    if (activeProgramDaerahFilter !== 'ALL') {
        list = list.filter(s => toUpperText(s.daerah) === activeProgramDaerahFilter);
    }
    if (activeJenisFilter !== 'ALL') {
        list = list.filter(s => s.type === activeJenisFilter);
    }
    return list;
}

window.setProgramDaerahFilter = function(daerahVal) {
    const normalized = toUpperText(daerahVal, 'ALL');
    activeProgramDaerahFilter = normalized;

    const select = document.getElementById('filterProgramDaerah');
    if (select && select.value !== normalized) {
        select.value = normalized;
    }

    renderProgramTable();
};

window.setPencapaianDaerahFilter = function(daerahVal) {
    const normalized = toUpperText(daerahVal, 'ALL');
    activePencapaianDaerahFilter = normalized;

    const select = document.getElementById('filterPencapaianDaerah');
    if (select && select.value !== normalized) {
        select.value = normalized;
    }

    window.renderAllPencapaianTable();
};

function renderProgramTable() {
    const tbody = document.getElementById('programTableBody');
    if(!tbody) return;

    rebuildProgramStats(getProgramFilteredSchools());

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

    const isAdmin = isPppdmAdminUser();
    const fragment = document.createDocumentFragment();
    progArray.forEach((prog, index) => {
        const sPrev = prog.stats[yearPrev] || { SR: 0, SM: 0, Total: 0 };
        const sCurr = prog.stats[yearCurrent] || { SR: 0, SM: 0, Total: 0 };
        const progUpper = toUpperText(prog.name);

        const rowClass = sCurr.Total === 0 ? 'bg-slate-50/70 opacity-75' : 'bg-white hover:bg-purple-50/30';
        const tr = document.createElement('tr');
        tr.className = `${rowClass} border-b border-slate-100 transition duration-200`;

        const tdBil = document.createElement('td');
        tdBil.className = 'px-6 py-3 text-center text-xs font-bold text-slate-400 cell-bil cell-nowrap';
        tdBil.textContent = String(index + 1);
        tr.appendChild(tdBil);

        const tdProg = document.createElement('td');
        tdProg.className = 'px-6 py-3 font-bold text-slate-700 text-xs md:text-sm leading-snug cell-multiword school-name-wrap';
        const progFlex = document.createElement('div');
        progFlex.className = 'flex items-center justify-between gap-2';
        const progLabel = document.createElement('span');
        progLabel.className = 'cell-multiword school-name-wrap flex-1 min-w-0';
        progLabel.textContent = progUpper;
        progFlex.appendChild(progLabel);

        if (isAdmin) {
            const matchedProg = pppdmProgramsList.find(p => toUpperText(p.nama_program) === progUpper);
            const btnEdit = document.createElement('button');
            btnEdit.type = 'button';
            btnEdit.className = 'btn-edit-program shrink-0';
            btnEdit.title = 'EDIT NAMA PERTANDINGAN';
            const editIcon = document.createElement('i');
            editIcon.className = 'fas fa-edit text-xs';
            btnEdit.appendChild(editIcon);
            btnEdit.addEventListener('click', () => {
                window.openModalEditProgramPppdm(matchedProg ? matchedProg.id : '', progUpper);
            });
            progFlex.appendChild(btnEdit);
        }
        tdProg.appendChild(progFlex);
        tr.appendChild(tdProg);

        const numCells = [
            { text: String(sPrev.SR), cls: 'px-3 py-3 text-center text-xs font-medium text-slate-500 bg-slate-50/50 cell-nowrap' },
            { text: String(sPrev.SM), cls: 'px-3 py-3 text-center text-xs font-medium text-slate-500 bg-slate-50/50 cell-nowrap' },
            { text: String(sPrev.Total), cls: 'px-3 py-3 text-center text-xs font-black text-slate-600 bg-slate-100/60 cell-nowrap' },
            { text: String(sCurr.SR), cls: 'px-3 py-3 text-center text-xs font-bold text-green-600 bg-green-50/20 cell-nowrap' },
            { text: String(sCurr.SM), cls: 'px-3 py-3 text-center text-xs font-bold text-green-600 bg-green-50/20 cell-nowrap' },
            { text: String(sCurr.Total), cls: 'px-3 py-3 text-center text-sm font-black text-green-700 bg-green-50/60 cell-nowrap' }
        ];

        numCells.forEach(c => {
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
                    pesertaLine.className = 'text-[10px] font-semibold text-slate-500 school-name-wrap whitespace-normal break-words';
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
            infoWrap.className = 'min-w-0 flex-1 pr-2';
            const nameDiv = document.createElement('div');
            nameDiv.className = 'font-bold text-xs text-slate-800 school-name-wrap whitespace-normal break-words leading-snug';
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
    populatePencapaianProgramFilter();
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
        td.colSpan = 3;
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
        tdNama.className = 'px-4 py-2.5 font-semibold text-slate-700 cell-multiword school-name-wrap';
        tdNama.textContent = toUpperText(prog.nama_program);

        const tdStatus = document.createElement('td');
        tdStatus.className = 'px-4 py-2.5 text-center cell-nowrap';
        const btnStatus = document.createElement('button');
        btnStatus.type = 'button';
        const isActive = prog.status_aktif !== false;
        btnStatus.className = isActive
            ? 'min-h-[32px] px-2.5 py-1 rounded-full bg-emerald-100 text-emerald-700 border border-emerald-200 text-[10px] font-black uppercase hover:bg-emerald-200 transition badge-nowrap'
            : 'min-h-[32px] px-2.5 py-1 rounded-full bg-slate-100 text-slate-500 border border-slate-200 text-[10px] font-black uppercase hover:bg-slate-200 transition badge-nowrap';
        btnStatus.textContent = isActive ? 'AKTIF' : 'TIDAK AKTIF';
        btnStatus.title = 'KLIK UNTUK TUKAR STATUS AKTIF';
        btnStatus.addEventListener('click', () => {
            toggleProgramStatusPppdm(prog);
        });
        tdStatus.appendChild(btnStatus);

        const tdAksi = document.createElement('td');
        tdAksi.className = 'px-4 py-2.5 text-center cell-nowrap';
        const btnEdit = document.createElement('button');
        btnEdit.type = 'button';
        btnEdit.className = 'btn-edit-program';
        btnEdit.title = 'EDIT NAMA PERTANDINGAN';
        const editIcon = document.createElement('i');
        editIcon.className = 'fas fa-edit text-xs';
        btnEdit.appendChild(editIcon);
        btnEdit.addEventListener('click', () => {
            window.openModalEditProgramPppdm(prog.id, prog.nama_program);
        });
        tdAksi.appendChild(btnEdit);

        tr.appendChild(tdNama);
        tr.appendChild(tdStatus);
        tr.appendChild(tdAksi);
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
    const { data, error } = await db.rpc('nadim_pppdm_upsert_program', {
        p_id: payload.id ? Number(payload.id) : null,
        p_kod_program: payload.kod_program || null,
        p_nama_program: payload.nama_program,
        p_kategori: payload.kategori || 'DIGITAL',
        p_status_aktif: payload.status_aktif !== false,
        p_admin_id: getCurrentAdminIdentifier()
    });

    if (error) {
        throw error;
    }
    if (!Array.isArray(data) || data.length === 0) {
        throw new Error('PELAYAN TIDAK MENGESAHKAN REKOD PROGRAM YANG DISIMPAN.');
    }
    return data[0];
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
            id: prog.id,
            kod_program: prog.kod_program,
            nama_program: prog.nama_program,
            kategori: prog.kategori || 'DIGITAL',
            status_aktif: prog.status_aktif === false
        });
        await loadPppdmPrograms();
    } catch (err) {
        Swal.fire('RALAT', toUpperText(err && err.message, 'GAGAL MENGEMAS KINI STATUS PROGRAM.'), 'error');
    } finally {
        programSubmitBusy = false;
    }
}

window.openModalEditProgramPppdm = function(programId, namaProgramAsal) {
    if (!isPppdmAdminUser()) {
        Swal.fire('AKSES DITOLAK', 'HANYA PENTADBIR PPPDM BOLEH MENGEDIT NAMA PERTANDINGAN.', 'error');
        return;
    }

    const cleanOldName = toUpperText(namaProgramAsal);
    const matched = pppdmProgramsList.find(
        p => (programId && String(p.id) === String(programId)) || toUpperText(p.nama_program) === cleanOldName
    );

    if (!matched) {
        Swal.fire('REKOD TIDAK DITEMUI', 'PERTANDINGAN INI TIDAK DITEMUI DALAM SENARAI BERDAFTAR PPPDM.', 'warning');
        return;
    }

    const targetIdEl = document.getElementById('editPppdmProgramTargetId');
    const oldNameInputEl = document.getElementById('editPppdmProgramOldName');
    const displayOldEl = document.getElementById('displayEditPppdmProgramOldName');
    const newNameInputEl = document.getElementById('inputEditPppdmProgramNewName');

    if (targetIdEl) targetIdEl.value = String(matched.id);
    if (oldNameInputEl) oldNameInputEl.value = toUpperText(matched.nama_program);
    if (displayOldEl) displayOldEl.textContent = toUpperText(matched.nama_program);
    if (newNameInputEl) newNameInputEl.value = toUpperText(matched.nama_program);

    const modal = document.getElementById('modalEditProgramPppdm');
    if (modal) modal.classList.remove('hidden');
};

window.closeModalEditProgramPppdm = function() {
    const modal = document.getElementById('modalEditProgramPppdm');
    if (modal) modal.classList.add('hidden');
};

window.simpanEditNamaProgramPppdm = async function() {
    if (!isPppdmAdminUser() || editProgramSubmitBusy) return;

    const targetId = document.getElementById('editPppdmProgramTargetId')?.value || '';
    const oldName = toUpperText(document.getElementById('editPppdmProgramOldName')?.value);
    const newName = toUpperText(document.getElementById('inputEditPppdmProgramNewName')?.value);
    const btn = document.getElementById('btnSimpanEditProgramPppdm');

    if (!newName) {
        Swal.fire('MAKLUMAT TIDAK LENGKAP', 'SILA MASUKKAN NAMA PERTANDINGAN BAHARU.', 'warning');
        return;
    }

    const targetProg = pppdmProgramsList.find(
        p => (targetId && String(p.id) === String(targetId)) || toUpperText(p.nama_program) === oldName
    );
    if (!targetProg) {
        Swal.fire('RALAT', 'PERTANDINGAN SASARAN TIDAK DITEMUI.', 'error');
        return;
    }

    if (newName === toUpperText(targetProg.nama_program)) {
        window.closeModalEditProgramPppdm();
        return;
    }

    const isDuplicate = pppdmProgramsList.some(
        p => String(p.id) !== String(targetProg.id) && toUpperText(p.nama_program) === newName
    );
    if (isDuplicate) {
        Swal.fire('NAMA SUDAH WUJUD', 'NAMA PERTANDINGAN BAHARU INI SUDAH DIGUNAKAN OLEH PROGRAM LAIN.', 'warning');
        return;
    }

    editProgramSubmitBusy = true;
    if (btn) btn.disabled = true;

    try {
        await upsertProgramWithFallback({
            id: targetProg.id,
            kod_program: targetProg.kod_program,
            nama_program: newName,
            kategori: targetProg.kategori || 'DIGITAL',
            status_aktif: targetProg.status_aktif !== false
        });

        window.closeModalEditProgramPppdm();
        await loadPppdmPrograms();
        await fetchData();

        Swal.fire({
            icon: 'success',
            title: 'NAMA PERTANDINGAN DIKEMAS KINI',
            text: `BERJAYA DITUKAR KEPADA ${newName}.`,
            timer: 1800,
            showConfirmButton: false
        });
    } catch (err) {
        Swal.fire('RALAT KEMAS KINI', toUpperText(err && err.message, 'GAGAL MENGEMAS KINI NAMA PERTANDINGAN.'), 'error');
    } finally {
        editProgramSubmitBusy = false;
        if (btn) btn.disabled = false;
    }
};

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
                    selectedBulkSchoolCodes.add(toUpperText(row.kod_sekolah));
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
        nameDiv.className = 'text-xs font-bold text-slate-800 school-name-wrap whitespace-normal break-words leading-snug';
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
        kod_sekolah: toUpperText(kodSekolah),
        program_id: programId,
        tahun: tahunVal,
        penyertaan: true
    }));

    penyertaanSubmitBusy = true;
    if (btn) btn.disabled = true;

    try {
        const { data: savedRows, error } = await db
            .from('smpid_pppdm_penyertaan')
            .upsert(payloadRows, { onConflict: 'kod_sekolah,program_id,tahun' })
            .select('id, kod_sekolah, program_id, tahun, penyertaan');

        if (error) throw error;
        if (!Array.isArray(savedRows) || savedRows.length === 0) {
            throw new Error('PELAYAN TIDAK MENGESAHKAN REKOD PENYERTAAN YANG DISIMPAN.');
        }

        syncActiveYearToRecord(tahunVal);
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
        tdKod.className = 'px-3 py-2 font-mono font-bold text-slate-700 cell-code cell-nowrap';
        tdKod.textContent = toUpperText(r.kod_sekolah);

        const tdNama = document.createElement('td');
        tdNama.className = 'px-3 py-2 font-semibold text-slate-700 cell-multiword school-name-wrap';
        tdNama.textContent = toUpperText(r.nama_sekolah);

        const tdProg = document.createElement('td');
        tdProg.className = 'px-3 py-2 text-slate-600 cell-multiword';
        tdProg.textContent = toUpperText(r.nama_program);

        const tdTahun = document.createElement('td');
        tdTahun.className = 'px-3 py-2 text-center font-bold cell-nowrap';
        tdTahun.textContent = String(r.tahun);

        const tdStatus = document.createElement('td');
        tdStatus.className = 'px-3 py-2 text-center cell-nowrap';
        const badge = document.createElement('span');
        badge.className = r.isValid
            ? 'px-2 py-0.5 rounded bg-emerald-100 text-emerald-700 text-[10px] font-black badge-nowrap'
            : 'px-2 py-0.5 rounded bg-red-100 text-red-700 text-[10px] font-black badge-nowrap';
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
        const penyertaanPayload = parsedCsvValidRows.map(r => {
            const row = {
                kod_sekolah: r.kod_sekolah,
                program_id: r.program_id,
                tahun: r.tahun,
                penyertaan: r.penyertaan
            };
            if (ALLOWED_PPPDM_PERINGKAT.includes(r.peringkat) && r.pencapaian) {
                row.peringkat = r.peringkat;
                row.pencapaian = r.pencapaian;
            }
            if (r.nama_peserta) {
                row.nama_peserta = r.nama_peserta;
            }
            return row;
        });

        const { data: savedRows, error } = await db
            .from('smpid_pppdm_penyertaan')
            .upsert(penyertaanPayload, { onConflict: 'kod_sekolah,program_id,tahun' })
            .select('id, kod_sekolah, program_id, tahun, penyertaan');

        if (error) throw error;
        if (!Array.isArray(savedRows) || savedRows.length === 0) {
            throw new Error('PELAYAN TIDAK MENGESAHKAN REKOD CSV YANG DISIMPAN.');
        }

        const importedYears = [...new Set(savedRows.map(r => Number(r.tahun)).filter(y => !Number.isNaN(y) && y > 0))].sort((a, b) => b - a);
        if (importedYears.length > 0 && !importedYears.includes(yearCurrent)) {
            syncActiveYearToRecord(importedYears[0]);
        }

        const totalImported = savedRows.length;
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
            const matchProg = !progUpper || toUpperText(item.nama_program) === progUpper;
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
        tdSekolah.className = 'px-4 py-2.5 cell-multiword school-name-wrap';
        const namaDiv = document.createElement('div');
        namaDiv.className = 'font-bold text-slate-800 leading-snug cell-multiword school-name-wrap';
        namaDiv.textContent = `${namaSekolah} (${kod})`;
        tdSekolah.appendChild(namaDiv);

        if (pesertaUpper && pesertaUpper !== namaSekolah) {
            const pesertaDiv = document.createElement('div');
            pesertaDiv.className = 'text-[10px] font-semibold text-slate-500 mt-0.5';
            pesertaDiv.textContent = `PESERTA: ${pesertaUpper}`;
            tdSekolah.appendChild(pesertaDiv);
        }

        const tdPeringkat = document.createElement('td');
        tdPeringkat.className = 'px-4 py-2.5 text-center cell-nowrap';
        const lvlBadge = document.createElement('span');
        lvlBadge.className = peringkatUpper === 'KEBANGSAAN'
            ? 'px-2 py-0.5 rounded bg-purple-100 text-purple-700 border border-purple-200 text-[10px] font-black badge-nowrap'
            : 'px-2 py-0.5 rounded bg-blue-100 text-blue-700 border border-blue-200 text-[10px] font-black badge-nowrap';
        lvlBadge.textContent = peringkatUpper;
        tdPeringkat.appendChild(lvlBadge);

        const tdPencapaian = document.createElement('td');
        tdPencapaian.className = 'px-4 py-2.5 text-center cell-nowrap';
        const awardBadge = document.createElement('span');
        awardBadge.className = 'px-2.5 py-0.5 rounded bg-amber-100 text-amber-800 border border-amber-300 text-[10px] font-black badge-nowrap';
        awardBadge.textContent = pencapaianUpper;
        tdPencapaian.appendChild(awardBadge);

        const tdAksi = document.createElement('td');
        tdAksi.className = 'px-4 py-2.5 text-center cell-nowrap';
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
        const { data: savedRows, error: penyertaanErr } = await db
            .from('smpid_pppdm_penyertaan')
            .upsert(
                [{
                    kod_sekolah: kodSekolah,
                    program_id: parseInt(programIdVal, 10),
                    tahun: tahunVal,
                    penyertaan: true,
                    peringkat: peringkat,
                    pencapaian: pencapaian,
                    nama_peserta: namaPeserta
                }],
                { onConflict: 'kod_sekolah,program_id,tahun' }
            )
            .select('id, kod_sekolah, program_id, tahun, penyertaan, peringkat, pencapaian, nama_peserta');

        if (penyertaanErr) throw penyertaanErr;
        if (!Array.isArray(savedRows) || savedRows.length === 0) {
            throw new Error('PELAYAN TIDAK MENGESAHKAN REKOD PENCAPAIAN YANG DISIMPAN.');
        }

        const inputPencapaianEl = document.getElementById('inputPencapaianTertinggiPppdm');
        const inputPesertaEl = document.getElementById('inputPesertaPencapaianPppdm');
        if (inputPencapaianEl) inputPencapaianEl.value = '';
        if (inputPesertaEl) inputPesertaEl.value = '';

        syncActiveYearToRecord(tahunVal);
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
        const { data: updatedRows, error } = await db
            .from('smpid_pppdm_penyertaan')
            .update({
                penyertaan: true,
                peringkat: 'PENYERTAAN',
                pencapaian: '',
                nama_peserta: ''
            })
            .eq('id', id)
            .select('id');
        if (error) throw error;
        if (!Array.isArray(updatedRows) || updatedRows.length === 0) {
            throw new Error('REKOD TIDAK DITEMUI ATAU GAGAL DIKEMAS KINI DI PELAYAN.');
        }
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

function populatePencapaianProgramFilter() {
    const select = document.getElementById('filterPencapaianProgram');
    if (!select) return;
    const prevVal = select.value || 'ALL';
    clearElement(select);

    const fragment = document.createDocumentFragment();
    const allOpt = document.createElement('option');
    allOpt.value = 'ALL';
    allOpt.textContent = 'SEMUA PERTANDINGAN';
    fragment.appendChild(allOpt);

    (pppdmProgramsList || []).forEach(prog => {
        const opt = document.createElement('option');
        opt.value = String(prog.id);
        opt.textContent = toUpperText(prog.nama_program);
        fragment.appendChild(opt);
    });
    select.appendChild(fragment);

    if (prevVal !== 'ALL' && pppdmProgramsList.some(p => String(p.id) === prevVal)) {
        select.value = prevVal;
    }
}

window.renderAllPencapaianTable = function() {
    const tbody = document.getElementById('tbodyAllPencapaianPppdm');
    if (!tbody) return;

    syncQuickFilterPenyertaanButton();

    const yearScoped = allPencapaianRecords.filter(item => {
        if (Number(item && item.tahun) !== Number(yearCurrent)) return false;
        if (activePencapaianDaerahFilter !== 'ALL') {
            const sDaerah = getSchoolDaerah(item.kod_sekolah);
            if (sDaerah !== activePencapaianDaerahFilter) return false;
        }
        if (activeJenisFilter !== 'ALL') {
            const sType = getSchoolType(item.kod_sekolah);
            if (sType !== activeJenisFilter) return false;
        }
        return true;
    });

    const validAchievementIds = new Set();
    const achievementOnlyRecords = yearScoped.filter(item => {
        const isAward = ALLOWED_PPPDM_PERINGKAT.includes(toUpperText(item.peringkat)) && Boolean(item.pencapaian);
        if (!isAward) return false;
        validAchievementIds.add(String(item.id));
        return true;
    });

    selectedPppdmPencapaianIds.forEach(idStr => {
        if (!validAchievementIds.has(idStr)) {
            selectedPppdmPencapaianIds.delete(idStr);
        }
    });

    const countNegeri = achievementOnlyRecords.filter(item => item.peringkat === 'NEGERI').length;
    const countKebangsaan = achievementOnlyRecords.filter(item => item.peringkat === 'KEBANGSAAN').length;

    const setTxt = (id, val) => {
        const el = document.getElementById(id);
        if (el) el.textContent = String(val);
    };
    setTxt('lbl-pencapaian-year', yearCurrent);
    setTxt('badgePencapaianYearTitle', yearCurrent);
    setTxt('kpi-all-pencapaian-total', yearScoped.length);
    setTxt('kpi-all-pencapaian-negeri', countNegeri);
    setTxt('kpi-all-pencapaian-kebangsaan', countKebangsaan);

    const programFilter = document.getElementById('filterPencapaianProgram')?.value || 'ALL';
    const peringkatFilter = document.getElementById('filterPencapaianPeringkat')?.value || 'ALL';
    const searchKeyword = toUpperText(document.getElementById('searchPencapaianPppdm')?.value);

    const filtered = achievementOnlyRecords.filter(item => {
        if (programFilter !== 'ALL' && String(item.program_id) !== String(programFilter)) {
            return false;
        }

        if (peringkatFilter !== 'ALL') {
            if (peringkatFilter === 'NEGERI' && item.peringkat !== 'NEGERI') return false;
            if (peringkatFilter === 'KEBANGSAAN' && item.peringkat !== 'KEBANGSAAN') return false;
        }

        if (searchKeyword) {
            const namaSekolah = resolveSchoolDisplayName(item.kod_sekolah);
            const searchTarget = `${toUpperText(item.kod_sekolah)} ${namaSekolah} ${toUpperText(item.nama_peserta)} ${toUpperText(item.nama_program)} ${toUpperText(item.pencapaian)} ${toUpperText(item.peringkat)}`;
            if (!searchTarget.includes(searchKeyword)) {
                return false;
            }
        }
        return true;
    });

    filteredAllPencapaianForCSV = filtered;
    const isAdmin = isPppdmAdminUser();
    const thBulkSelect = document.getElementById('thBulkSelectPppdmPencapaian');
    if (thBulkSelect) {
        if (isAdmin) {
            thBulkSelect.classList.remove('hidden');
        } else {
            thBulkSelect.classList.add('hidden');
        }
    }

    clearElement(tbody);

    if (filtered.length === 0) {
        const emptyTr = document.createElement('tr');
        const emptyTd = document.createElement('td');
        emptyTd.colSpan = isAdmin ? 8 : 7;
        emptyTd.className = 'p-8 text-center text-slate-400 font-bold text-xs italic';
        emptyTd.textContent = `TIADA REKOD PENCAPAIAN (NEGERI / KEBANGSAAN) DITEMUI BAGI TAHUN ${yearCurrent}.`;
        emptyTr.appendChild(emptyTd);
        tbody.appendChild(emptyTr);
        updateBulkSelectionPppdmUI();
        return;
    }

    const fragment = document.createDocumentFragment();
    filtered.forEach((item, index) => {
        const itemIdStr = String(item.id);
        const kodUpper = toUpperText(item.kod_sekolah);
        const namaSekolah = resolveSchoolDisplayName(kodUpper);
        const peringkatUpper = toUpperText(item.peringkat);
        const pencapaianDisplay = toUpperText(item.pencapaian);
        const pesertaDisplay = toUpperText(item.nama_peserta, '-');

        const tr = document.createElement('tr');
        const isRowSelected = isAdmin && selectedPppdmPencapaianIds.has(itemIdStr);
        tr.className = isRowSelected
            ? 'bg-indigo-50/80 hover:bg-indigo-100/70 transition border-b border-indigo-200'
            : 'bg-amber-50/20 hover:bg-amber-50/50 transition border-b border-slate-100';

        if (isAdmin) {
            const tdCb = document.createElement('td');
            tdCb.className = 'px-3 py-3 text-center w-11';
            const cb = document.createElement('input');
            cb.type = 'checkbox';
            cb.className = 'cb-pppdm-pencapaian w-4 h-4 accent-indigo-600 cursor-pointer rounded';
            cb.value = itemIdStr;
            cb.checked = isRowSelected;
            cb.setAttribute('aria-label', `PILIH REKOD ${kodUpper}`);
            cb.addEventListener('change', () => {
                if (cb.checked) {
                    selectedPppdmPencapaianIds.add(itemIdStr);
                } else {
                    selectedPppdmPencapaianIds.delete(itemIdStr);
                }
                updateBulkSelectionPppdmUI();
            });
            tdCb.appendChild(cb);
            tr.appendChild(tdCb);
        }

        const tdBil = document.createElement('td');
        tdBil.className = 'px-4 py-3 text-center text-xs font-bold text-slate-400 cell-bil cell-nowrap';
        tdBil.textContent = String(index + 1);

        const tdSekolah = document.createElement('td');
        tdSekolah.className = 'px-4 py-3 cell-multiword school-name-wrap';
        const kodDiv = document.createElement('div');
        kodDiv.className = 'font-mono text-[11px] font-black text-indigo-600 cell-code cell-nowrap';
        kodDiv.textContent = kodUpper;
        const sekDiv = document.createElement('div');
        sekDiv.className = 'text-xs font-bold text-slate-800 leading-snug cell-multiword school-name-wrap';
        sekDiv.textContent = namaSekolah;
        tdSekolah.appendChild(kodDiv);
        tdSekolah.appendChild(sekDiv);

        const tdProgram = document.createElement('td');
        tdProgram.className = 'px-4 py-3 cell-multiword';
        const progDiv = document.createElement('div');
        progDiv.className = 'text-xs font-bold text-slate-800 leading-snug cell-multiword';
        progDiv.textContent = toUpperText(item.nama_program, '-');
        tdProgram.appendChild(progDiv);

        const tdPeringkat = document.createElement('td');
        tdPeringkat.className = 'px-4 py-3 text-center cell-nowrap';
        const lvlBadge = document.createElement('span');
        if (peringkatUpper === 'KEBANGSAAN') {
            lvlBadge.className = 'inline-block px-2 py-0.5 rounded bg-purple-100 text-purple-700 border border-purple-200 text-[10px] font-black badge-nowrap';
        } else {
            lvlBadge.className = 'inline-block px-2 py-0.5 rounded bg-blue-100 text-blue-700 border border-blue-200 text-[10px] font-black badge-nowrap';
        }
        lvlBadge.textContent = peringkatUpper;
        tdPeringkat.appendChild(lvlBadge);

        const tdPencapaian = document.createElement('td');
        tdPencapaian.className = 'px-4 py-3 text-center cell-nowrap';
        const awardBadge = document.createElement('span');
        awardBadge.className = 'inline-block px-2.5 py-0.5 rounded bg-amber-100 text-amber-800 border border-amber-300 text-[10px] font-black badge-nowrap';
        awardBadge.textContent = pencapaianDisplay;
        tdPencapaian.appendChild(awardBadge);

        const tdPeserta = document.createElement('td');
        tdPeserta.className = 'px-4 py-3 text-xs font-semibold text-slate-700 leading-snug cell-multiword';
        tdPeserta.textContent = pesertaDisplay;

        const tdAksi = document.createElement('td');
        tdAksi.className = 'px-4 py-3 text-center cell-nowrap';
        const btnWrap = document.createElement('div');
        btnWrap.className = 'inline-flex items-center justify-center gap-1.5';

        if (isAdmin) {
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
        tr.appendChild(tdProgram);
        tr.appendChild(tdPeringkat);
        tr.appendChild(tdPencapaian);
        tr.appendChild(tdPeserta);
        tr.appendChild(tdAksi);
        fragment.appendChild(tr);
    });

    tbody.appendChild(fragment);
    updateBulkSelectionPppdmUI();
};

window.downloadAllPencapaianCSV = function() {
    if (!filteredAllPencapaianForCSV || filteredAllPencapaianForCSV.length === 0) {
        Swal.fire('TIADA DATA', `TIADA REKOD PENCAPAIAN PPPDM UNTUK DIEKSPORT BAGI TAHUN ${yearCurrent}.`, 'info');
        return;
    }

    let csvContent = 'BIL,KOD SEKOLAH,NAMA SEKOLAH,JENIS SEKOLAH,DAERAH,PERTANDINGAN / PROGRAM PPPDM,PERINGKAT,PENCAPAIAN,PESERTA / PASUKAN,TAHUN\n';

    filteredAllPencapaianForCSV.forEach((item, idx) => {
        const clean = str => `"${toUpperText(str).replace(/"/g, '""')}"`;
        const namaSekolah = resolveSchoolDisplayName(item.kod_sekolah);
        const pencapaianVal = toUpperText(item.pencapaian);

        const row = [
            idx + 1,
            clean(item.kod_sekolah),
            clean(namaSekolah),
            clean(getSchoolType(item.kod_sekolah)),
            clean(getSchoolDaerah(item.kod_sekolah)),
            clean(item.nama_program),
            clean(item.peringkat),
            clean(pencapaianVal),
            clean(item.nama_peserta || '-'),
            Number(item.tahun) || yearCurrent
        ];
        csvContent += row.join(',') + '\n';
    });

    const blob = new Blob(['\uFEFF' + csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    try {
        const link = document.createElement('a');
        link.href = url;
        link.download = `Rekod_Keseluruhan_PPPDM_${yearCurrent}_${new Date().toISOString().slice(0, 10)}.csv`;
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

async function copyTextToClipboard(text) {
    if (!text) return false;
    if (navigator.clipboard && window.isSecureContext) {
        try {
            await navigator.clipboard.writeText(text);
            return true;
        } catch {}
    }
    try {
        const textarea = document.createElement('textarea');
        textarea.value = text;
        textarea.setAttribute('readonly', '');
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        textarea.style.pointerEvents = 'none';
        document.body.appendChild(textarea);
        textarea.select();
        textarea.setSelectionRange(0, textarea.value.length);
        const copied = document.execCommand('copy');
        document.body.removeChild(textarea);
        return Boolean(copied);
    } catch {
        return false;
    }
}

function getActiveScopeDescription(daerahOverride = null, includeParlimen = true) {
    const daerahVal = toUpperText(
        daerahOverride !== null ? daerahOverride : document.getElementById('filterDaerah')?.value,
        'ALL'
    );
    const parlimenVal = toUpperText(document.getElementById('filterParlimen')?.value, 'ALL');
    const jenisLabel = activeJenisFilter === 'SM'
        ? 'Sekolah Menengah (SM)'
        : activeJenisFilter === 'SR'
            ? 'Sekolah Rendah (SR)'
            : 'Semua Kategori Sekolah (SR & SM)';
    const daerahLabel = daerahVal !== 'ALL' ? `Daerah ${daerahVal}` : 'Semua Daerah';
    if (!includeParlimen) {
        return `${jenisLabel} | ${daerahLabel}`;
    }
    const parlimenLabel = parlimenVal !== 'ALL' ? `Parlimen ${parlimenVal}` : 'Semua Parlimen';
    return `${jenisLabel} | ${daerahLabel} | ${parlimenLabel}`;
}

function buildChatGptInfographicPrompt({ titleMalay, subtitleMalay, filterSummary, kpiLines, breakdownLines }) {
    return [
        'Create a high-resolution professional widescreen infographic in 16:9 landscape aspect ratio.',
        'VISUAL THEME & ART DIRECTION: Modern Low Poly geometric design aesthetic with crisp faceted polygonal surfaces, subtle gradient depth, clean modular data cards, bold typographic hierarchy, and balanced whitespace on a refined light-slate and indigo-emerald low-poly geometric backdrop.',
        'STRICT PROHIBITION: Do NOT include any logos, official emblems, crests, coats of arms, seals, watermarks, or flags anywhere in the design.',
        'LANGUAGE REQUIREMENT: All visible titles, headings, chart labels, KPI cards, badges, and captions inside the infographic MUST be written strictly in accurate, formal Bahasa Melayu.',
        '',
        'INFOGRAPHIC HEADER (IN BAHASA MELAYU):',
        `- Main Title: "${titleMalay}"`,
        `- Subtitle: "${subtitleMalay}"`,
        `- Active Filter Context Badge: "${filterSummary}"`,
        '',
        'KEY SUMMARY METRIC CARDS (IN BAHASA MELAYU):',
        ...kpiLines,
        '',
        'DETAILED DATA VISUALIZATION & BREAKDOWN (IN BAHASA MELAYU):',
        ...breakdownLines,
        '',
        'LAYOUT & TYPOGRAPHY RULES:',
        '- Organize into a clear 16:9 grid: top banner header, middle row of bold KPI summary cards, and bottom split panel featuring low-poly styled bar/comparison charts and ranked highlight cards.',
        '- Ensure every Bahasa Melayu word and number is spelled accurately, sharply legible, with high contrast and zero overlapping text.'
    ].join('\n');
}

window.salinPromptInfografikProgram = async function() {
    rebuildProgramStats(getProgramFilteredSchools());
    const progEntries = Object.keys(programStats || {}).map(name => {
        const sCurr = programStats[name]?.[yearCurrent] || { SR: 0, SM: 0, Total: 0 };
        const sPrev = programStats[name]?.[yearPrev] || { SR: 0, SM: 0, Total: 0 };
        return {
            name: toUpperText(name),
            currSr: Number(sCurr.SR) || 0,
            currSm: Number(sCurr.SM) || 0,
            currTotal: Number(sCurr.Total) || 0,
            prevSr: Number(sPrev.SR) || 0,
            prevSm: Number(sPrev.SM) || 0,
            prevTotal: Number(sPrev.Total) || 0
        };
    });

    const activeCurrPrograms = progEntries
        .filter(p => p.currTotal > 0 || p.prevTotal > 0)
        .sort((a, b) => (b.currTotal - a.currTotal) || (b.prevTotal - a.prevTotal));

    if (activeCurrPrograms.length === 0) {
        Swal.fire('TIADA DATA', `TIADA DATA PROGRAM DITAPIS UNTUK DIJANA PROMPT BAGI TAHUN ${yearCurrent}.`, 'info');
        return;
    }

    const totalProgramCount = activeCurrPrograms.length;
    const totalCurrPenyertaan = activeCurrPrograms.reduce((sum, p) => sum + p.currTotal, 0);
    const totalCurrSr = activeCurrPrograms.reduce((sum, p) => sum + p.currSr, 0);
    const totalCurrSm = activeCurrPrograms.reduce((sum, p) => sum + p.currSm, 0);
    const totalPrevPenyertaan = activeCurrPrograms.reduce((sum, p) => sum + p.prevTotal, 0);
    const diffTotal = totalCurrPenyertaan - totalPrevPenyertaan;
    const trendLabel = diffTotal > 0
        ? `Meningkat +${diffTotal} penyertaan berbanding ${yearPrev}`
        : diffTotal < 0
            ? `Menurun ${diffTotal} penyertaan berbanding ${yearPrev}`
            : `Kekal sama berbanding ${yearPrev}`;

    const topPrograms = activeCurrPrograms.slice(0, 8);
    const breakdownLines = topPrograms.map((p, idx) =>
        `- ${idx + 1}. "${p.name}": Tahun ${yearCurrent} = ${p.currTotal} penyertaan (SR: ${p.currSr}, SM: ${p.currSm}) | Tahun ${yearPrev} = ${p.prevTotal} penyertaan`
    );

    if (activeCurrPrograms.length > 8) {
        breakdownLines.push(`- Note Footer: "Paparan 8 program teratas daripada keseluruhan ${activeCurrPrograms.length} program ditapis."`);
    }

    const promptText = buildChatGptInfographicPrompt({
        titleMalay: `ANALISA KEKERAPAN PENYERTAAN PROGRAM PPPDM ${yearCurrent}`,
        subtitleMalay: `Perbandingan Penyertaan Sekolah Rendah & Sekolah Menengah (${yearPrev} vs ${yearCurrent})`,
        filterSummary: `Tahun: ${yearCurrent} | ${getActiveScopeDescription(activeProgramDaerahFilter, false)}`,
        kpiLines: [
            `- Card 1: "Jumlah Program Tersenarai" = "${totalProgramCount} Program"`,
            `- Card 2: "Jumlah Penyertaan ${yearCurrent}" = "${totalCurrPenyertaan} Penyertaan (${trendLabel})"`,
            `- Card 3: "Pecahan Sekolah Rendah (SR) ${yearCurrent}" = "${totalCurrSr} Penyertaan"`,
            `- Card 4: "Pecahan Sekolah Menengah (SM) ${yearCurrent}" = "${totalCurrSm} Penyertaan"`,
            `- Card 5: "Jumlah Penyertaan ${yearPrev}" = "${totalPrevPenyertaan} Penyertaan"`
        ],
        breakdownLines
    });

    const copied = await copyTextToClipboard(promptText);
    if (copied) {
        Swal.fire({
            icon: 'success',
            title: 'PROMPT INFOGRAFIK DISALIN',
            text: `ARAHAN 16:9 LOW POLY (${totalProgramCount} PROGRAM DITAPIS) SEDIA DITAMPAL KE CHATGPT.`,
            timer: 2000,
            showConfirmButton: false
        });
    } else {
        Swal.fire('GAGAL SALIN AUTOMATIK', 'SILA BENARKAN AKSES PAPAN KERATAN PELAYAR ANDA.', 'warning');
    }
};

window.salinPromptInfografikPencapaian = async function() {
    const records = Array.isArray(filteredAllPencapaianForCSV) ? filteredAllPencapaianForCSV : [];
    if (records.length === 0) {
        Swal.fire('TIADA DATA', `TIADA REKOD PENCAPAIAN DITAPIS BAGI TAHUN ${yearCurrent}.`, 'info');
        return;
    }

    const programSelect = document.getElementById('filterPencapaianProgram');
    const selectedProgVal = programSelect?.value || 'ALL';
    const selectedProgLabel = selectedProgVal !== 'ALL' && programSelect?.selectedOptions?.[0]
        ? toUpperText(programSelect.selectedOptions[0].textContent)
        : 'Semua Pertandingan';

    const peringkatVal = toUpperText(document.getElementById('filterPencapaianPeringkat')?.value, 'ALL');
    const peringkatLabel = peringkatVal !== 'ALL' ? peringkatVal : 'Negeri & Kebangsaan';
    const searchKeyword = toUpperText(document.getElementById('searchPencapaianPppdm')?.value);

    const totalRecords = records.length;
    const countKebangsaan = records.filter(r => toUpperText(r.peringkat) === 'KEBANGSAAN').length;
    const countNegeri = records.filter(r => toUpperText(r.peringkat) === 'NEGERI').length;
    const uniqueSchoolsCount = new Set(records.map(r => toUpperText(r.kod_sekolah)).filter(Boolean)).size;
    const srCount = records.filter(r => getSchoolType(r.kod_sekolah) === 'SR').length;
    const smCount = records.filter(r => getSchoolType(r.kod_sekolah) === 'SM').length;

    const awardCounts = {};
    const schoolCounts = {};
    records.forEach(r => {
        const award = toUpperText(r.pencapaian, 'LAIN-LAIN');
        awardCounts[award] = (awardCounts[award] || 0) + 1;

        const kod = toUpperText(r.kod_sekolah);
        if (kod) {
            schoolCounts[kod] = (schoolCounts[kod] || 0) + 1;
        }
    });

    const topAwards = Object.entries(awardCounts)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 6);

    const topSchools = Object.entries(schoolCounts)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5);

    const highlightedWinners = [...records]
        .sort((a, b) => getAchievementCompositeScore(b) - getAchievementCompositeScore(a))
        .slice(0, 5);

    const breakdownLines = [
        '- Chart 1 (Donut/Bar - Pecahan Mengikut Tahap Pencapaian):',
        ...topAwards.map(([award, count]) => `  * "${award}": ${count} rekod`),
        '- Chart 2 (Top Sekolah Paling Cemerlang Dalam Tapisan):',
        ...topSchools.map(([kod, count], idx) => `  * ${idx + 1}. "${resolveSchoolDisplayName(kod)} (${kod})": ${count} pencapaian`),
        '- Highlight Cards (Pencapaian Tertinggi Terpilih):',
        ...highlightedWinners.map(w => {
            const schoolName = resolveSchoolDisplayName(w.kod_sekolah);
            return `  * "${schoolName}" — ${toUpperText(w.pencapaian)} (${toUpperText(w.peringkat)}) dalam "${toUpperText(w.nama_program)}"`;
        })
    ];

    const filterParts = [
        `Tahun: ${yearCurrent}`,
        `Pertandingan: ${selectedProgLabel}`,
        `Peringkat: ${peringkatLabel}`,
        getActiveScopeDescription(activePencapaianDaerahFilter, false)
    ];
    if (searchKeyword) {
        filterParts.push(`Carian: "${searchKeyword}"`);
    }

    const promptText = buildChatGptInfographicPrompt({
        titleMalay: `REKOD PENCAPAIAN TERTINGGI PPPDM ${yearCurrent}`,
        subtitleMalay: `Rumusan Kecemerlangan Peringkat Negeri & Kebangsaan (${selectedProgLabel})`,
        filterSummary: filterParts.join(' | '),
        kpiLines: [
            `- Card 1: "Jumlah Rekod Pencapaian" = "${totalRecords} Rekod"`,
            `- Card 2: "Peringkat Kebangsaan" = "${countKebangsaan} Pencapaian"`,
            `- Card 3: "Peringkat Negeri" = "${countNegeri} Pencapaian"`,
            `- Card 4: "Sekolah Cemerlang Terlibat" = "${uniqueSchoolsCount} Sekolah (SR: ${srCount}, SM: ${smCount})"`
        ],
        breakdownLines
    });

    const copied = await copyTextToClipboard(promptText);
    if (copied) {
        Swal.fire({
            icon: 'success',
            title: 'PROMPT INFOGRAFIK DISALIN',
            text: `ARAHAN 16:9 LOW POLY (${totalRecords} REKOD PENCAPAIAN DITAPIS) SEDIA DITAMPAL KE CHATGPT.`,
            timer: 2000,
            showConfirmButton: false
        });
    } else {
        Swal.fire('GAGAL SALIN AUTOMATIK', 'SILA BENARKAN AKSES PAPAN KERATAN PELAYAR ANDA.', 'warning');
    }
};

function populateEditSekolahDropdown(selectedKod = '') {
    const select = document.getElementById('editPppdmKodSekolah');
    if (!select) return;
    clearElement(select);

    const fragment = document.createDocumentFragment();
    const seen = new Set();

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

function populateEditTahunDropdown(selectedYear) {
    const select = document.getElementById('editPppdmTahun');
    if (!select) return;
    const calYear = new Date().getFullYear();
    const yearSet = new Set([calYear + 1, calYear, calYear - 1, calYear - 2, ...availableYears]);
    if (selectedYear) {
        yearSet.add(Number(selectedYear));
    }
    const sortedYears = [...yearSet].filter(y => !Number.isNaN(y)).sort((a, b) => b - a);
    clearElement(select);

    const fragment = document.createDocumentFragment();
    sortedYears.forEach(yr => {
        const opt = document.createElement('option');
        opt.value = String(yr);
        opt.textContent = yr === calYear ? `${yr} (TAHUN SEMASA)` : String(yr);
        fragment.appendChild(opt);
    });
    select.appendChild(fragment);
    if (selectedYear) {
        select.value = String(selectedYear);
    }
}

function populateEditProgramSelectDropdown(selectedProgramId) {
    const select = document.getElementById('editPppdmProgramId');
    if (!select) return;
    clearElement(select);

    const fragment = document.createDocumentFragment();
    (pppdmProgramsList || []).forEach(prog => {
        const opt = document.createElement('option');
        opt.value = String(prog.id);
        opt.textContent = toUpperText(prog.nama_program);
        fragment.appendChild(opt);
    });
    select.appendChild(fragment);

    if (selectedProgramId) {
        select.value = String(selectedProgramId);
    }
}

window.openModalEditPencapaianPppdm = function(id) {
    if (!isPppdmAdminUser()) {
        Swal.fire('AKSES DITOLAK', 'HANYA PENTADBIR PPPDM BOLEH MENGEDIT REKOD INI.', 'error');
        return;
    }
    const item = allPencapaianRecords.find(r => String(r.id) === String(id));
    if (!item) return;

    populateEditSekolahDropdown(item.kod_sekolah);
    populateEditTahunDropdown(item.tahun);
    populateEditProgramSelectDropdown(item.program_id);

    document.getElementById('editPppdmPenyertaanId').value = String(item.id);
    document.getElementById('editPppdmPeringkat').value = ALLOWED_PPPDM_PERINGKAT.includes(item.peringkat) ? item.peringkat : 'PENYERTAAN';
    document.getElementById('editPppdmPencapaian').value = toUpperText(item.pencapaian);
    document.getElementById('editPppdmNamaPeserta').value = toUpperText(item.nama_peserta);

    window.toggleEditPppdmPeringkat();

    const modal = document.getElementById('modalEditPencapaianPppdm');
    if (modal) modal.classList.remove('hidden');
};

window.closeModalEditPencapaianPppdm = function() {
    const modal = document.getElementById('modalEditPencapaianPppdm');
    if (modal) modal.classList.add('hidden');
};

window.toggleEditPppdmPeringkat = function() {
    const peringkat = toUpperText(document.getElementById('editPppdmPeringkat')?.value, 'PENYERTAAN');
    const inputPencapaian = document.getElementById('editPppdmPencapaian');
    if (!inputPencapaian) return;

    if (ALLOWED_PPPDM_PERINGKAT.includes(peringkat)) {
        inputPencapaian.required = true;
        inputPencapaian.placeholder = 'WAJIB (CONTOH: JOHAN / EMAS / NAIB JOHAN)';
    } else {
        inputPencapaian.required = false;
        inputPencapaian.placeholder = 'PILIHAN (KOSONGKAN UNTUK PENYERTAAN)';
    }
};

window.simpanEditPencapaianPppdm = async function() {
    if (!isPppdmAdminUser() || editPencapaianSubmitBusy) return;

    const id = document.getElementById('editPppdmPenyertaanId')?.value || '';
    const existingItem = allPencapaianRecords.find(r => String(r.id) === String(id));
    if (!id || !existingItem) {
        return;
    }

    const kodSekolah = toUpperText(document.getElementById('editPppdmKodSekolah')?.value);
    const tahun = parseInt(document.getElementById('editPppdmTahun')?.value || '', 10);
    const programId = parseInt(document.getElementById('editPppdmProgramId')?.value || '', 10);
    const peringkat = toUpperText(document.getElementById('editPppdmPeringkat')?.value, 'PENYERTAAN');
    const pencapaian = toUpperText(document.getElementById('editPppdmPencapaian')?.value);
    const namaPeserta = toUpperText(document.getElementById('editPppdmNamaPeserta')?.value);
    const btn = document.getElementById('btnSimpanEditPppdmPencapaian');

    if (!kodSekolah || Number.isNaN(tahun) || Number.isNaN(programId)) {
        Swal.fire('MAKLUMAT TIDAK LENGKAP', 'SILA LENGKAPKAN SEMUA RUANGAN WAJIB SEBELUM MENYIMPAN.', 'warning');
        return;
    }

    if (ALLOWED_PPPDM_PERINGKAT.includes(peringkat) && !pencapaian) {
        Swal.fire('PENCAPAIAN DIPERLUKAN', 'SILA MASUKKAN TAHAP PENCAPAIAN BAGI PERINGKAT NEGERI ATAU KEBANGSAAN.', 'warning');
        return;
    }

    const duplicateRecord = allPencapaianRecords.find(
        r =>
            String(r.id) !== String(id) &&
            toUpperText(r.kod_sekolah) === kodSekolah &&
            Number(r.program_id) === programId &&
            Number(r.tahun) === tahun
    );
    if (duplicateRecord) {
        Swal.fire('REKOD BERTINDIH', 'SEKOLAH INI SUDAH MEMPUNYAI REKOD BAGI PERTANDINGAN DAN TAHUN TERSEBUT.', 'warning');
        return;
    }

    editPencapaianSubmitBusy = true;
    if (btn) btn.disabled = true;

    try {
        const { data: updatedRows, error } = await db
            .from('smpid_pppdm_penyertaan')
            .update({
                kod_sekolah: kodSekolah,
                program_id: programId,
                tahun: tahun,
                penyertaan: true,
                peringkat: ALLOWED_PPPDM_PERINGKAT.includes(peringkat) ? peringkat : 'PENYERTAAN',
                pencapaian: ALLOWED_PPPDM_PERINGKAT.includes(peringkat) ? pencapaian : '',
                nama_peserta: namaPeserta
            })
            .eq('id', id)
            .select('id, kod_sekolah, program_id, tahun, penyertaan, peringkat, pencapaian, nama_peserta');
        if (error) throw error;
        if (!Array.isArray(updatedRows) || updatedRows.length === 0) {
            throw new Error('PELAYAN TIDAK MENGESAHKAN PERUBAHAN REKOD YANG DISUNTING.');
        }

        syncActiveYearToRecord(tahun);
        window.closeModalEditPencapaianPppdm();
        await fetchData();

        Swal.fire({
            icon: 'success',
            title: 'REKOD DIKEMAS KINI',
            text: 'PERUBAHAN REKOD PPPDM TELAH BERJAYA DISIMPAN.',
            timer: 1500,
            showConfirmButton: false
        });
    } catch (err) {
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
        const { data: deletedRows, error } = await db
            .from('smpid_pppdm_penyertaan')
            .delete()
            .eq('id', id)
            .select('id');
        if (error) throw error;
        if (!Array.isArray(deletedRows) || deletedRows.length === 0) {
            throw new Error('REKOD TIDAK DITEMUI ATAU GAGAL DIPADAM DI PELAYAN.');
        }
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

function syncQuickFilterPenyertaanButton() {
    const btn = document.getElementById('btnQuickFilterPenyertaan');
    const select = document.getElementById('filterPencapaianPeringkat');
    if (btn) {
        btn.classList.add('hidden');
    }
    if (select && select.value === 'PENYERTAAN') {
        select.value = 'ALL';
    }
}

window.toggleQuickPenyertaanFilter = function() {
    const select = document.getElementById('filterPencapaianPeringkat');
    if (select) select.value = 'ALL';
    window.renderAllPencapaianTable();
};

function updateBulkSelectionPppdmUI() {
    const bulkBar = document.getElementById('bulkActionsPppdmPencapaian');
    const countSpan = document.getElementById('countSelectedPppdmPencapaian');
    const selectAllCb = document.getElementById('selectAllPppdmPencapaian');
    const isAdmin = isPppdmAdminUser();

    if (!isAdmin) {
        if (bulkBar) bulkBar.classList.add('hidden');
        if (selectAllCb) {
            selectAllCb.checked = false;
            selectAllCb.indeterminate = false;
        }
        return;
    }

    const totalSelected = selectedPppdmPencapaianIds.size;
    if (countSpan) {
        countSpan.textContent = String(totalSelected);
    }

    if (bulkBar) {
        if (totalSelected > 0) {
            bulkBar.classList.remove('hidden');
        } else {
            bulkBar.classList.add('hidden');
        }
    }

    if (selectAllCb) {
        const visibleItems = Array.isArray(filteredAllPencapaianForCSV) ? filteredAllPencapaianForCSV : [];
        if (visibleItems.length === 0) {
            selectAllCb.checked = false;
            selectAllCb.indeterminate = false;
        } else {
            const selectedVisibleCount = visibleItems.filter(item =>
                selectedPppdmPencapaianIds.has(String(item.id))
            ).length;
            selectAllCb.checked = selectedVisibleCount === visibleItems.length;
            selectAllCb.indeterminate = selectedVisibleCount > 0 && selectedVisibleCount < visibleItems.length;
        }
    }
}

window.toggleSelectAllPppdmPencapaian = function(checkboxEl) {
    if (!isPppdmAdminUser()) return;
    const shouldSelect = Boolean(checkboxEl && checkboxEl.checked);
    const visibleItems = Array.isArray(filteredAllPencapaianForCSV) ? filteredAllPencapaianForCSV : [];

    visibleItems.forEach(item => {
        const idStr = String(item.id);
        if (shouldSelect) {
            selectedPppdmPencapaianIds.add(idStr);
        } else {
            selectedPppdmPencapaianIds.delete(idStr);
        }
    });

    window.renderAllPencapaianTable();
};

window.selectVisiblePenyertaanPppdm = function() {
    if (!isPppdmAdminUser()) return;
    Swal.fire('MAKLUMAN', 'REKOD PENYERTAAN TIDAK DIPAPARKAN DALAM JADUAL PENCAPAIAN.', 'info');
    window.renderAllPencapaianTable();
};

window.clearSelectedPppdmPencapaian = function() {
    selectedPppdmPencapaianIds.clear();
    window.renderAllPencapaianTable();
};

window.toggleBulkFieldState = function(checkboxId, targetId) {
    const chk = document.getElementById(checkboxId);
    const target = document.getElementById(targetId);
    if (!chk || !target) return;

    target.disabled = !chk.checked;
    if (chk.checked && typeof target.focus === 'function') {
        target.focus();
    }
};

window.onChangeBulkEditPppdmPeringkat = function() {
    const peringkat = toUpperText(document.getElementById('bulkEditPppdmPeringkat')?.value, 'PENYERTAAN');
    const inputPencapaian = document.getElementById('bulkEditPppdmPencapaian');
    const chkPencapaian = document.getElementById('chkBulkPppdmPencapaian');
    if (!inputPencapaian) return;

    if (ALLOWED_PPPDM_PERINGKAT.includes(peringkat)) {
        inputPencapaian.placeholder = 'WAJIB (CONTOH: JOHAN / EMAS / NAIB JOHAN)';
        if (chkPencapaian && !chkPencapaian.checked) {
            chkPencapaian.checked = true;
            inputPencapaian.disabled = false;
        }
    } else {
        inputPencapaian.placeholder = 'PILIHAN (KOSONGKAN UNTUK PENYERTAAN)';
    }
};

function populateBulkEditProgramDropdown() {
    const select = document.getElementById('bulkEditPppdmProgramId');
    if (!select) return;
    clearElement(select);

    const fragment = document.createDocumentFragment();
    const defaultOpt = document.createElement('option');
    defaultOpt.value = '';
    defaultOpt.textContent = '-- PILIH PERTANDINGAN --';
    fragment.appendChild(defaultOpt);

    (pppdmProgramsList || []).forEach(prog => {
        const opt = document.createElement('option');
        opt.value = String(prog.id);
        opt.textContent = toUpperText(prog.nama_program);
        fragment.appendChild(opt);
    });
    select.appendChild(fragment);
}

function populateBulkEditTahunDropdown() {
    const select = document.getElementById('bulkEditPppdmTahun');
    if (!select) return;
    const calYear = new Date().getFullYear();
    const yearSet = new Set([calYear + 1, calYear, calYear - 1, calYear - 2, ...availableYears]);
    const sortedYears = [...yearSet].filter(y => !Number.isNaN(y)).sort((a, b) => b - a);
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

window.openModalBulkEditPencapaianPppdm = function() {
    if (!isPppdmAdminUser()) {
        Swal.fire('AKSES DITOLAK', 'HANYA PENTADBIR PPPDM BOLEH MELAKUKAN EDIT PUKAL.', 'error');
        return;
    }

    const selectedRecords = pencapaianRawList.filter(r => selectedPppdmPencapaianIds.has(String(r.id)));
    if (selectedRecords.length === 0) {
        Swal.fire('TIADA REKOD DIPILIH', 'SILA TANDAKAN SEKURANG-KURANGNYA SATU REKOD DALAM JADUAL.', 'warning');
        return;
    }

    populateBulkEditProgramDropdown();
    populateBulkEditTahunDropdown();

    const fieldPairs = [
        ['chkBulkPppdmProgram', 'bulkEditPppdmProgramId'],
        ['chkBulkPppdmPeringkat', 'bulkEditPppdmPeringkat'],
        ['chkBulkPppdmPencapaian', 'bulkEditPppdmPencapaian'],
        ['chkBulkPppdmTahun', 'bulkEditPppdmTahun'],
        ['chkBulkPppdmNamaPeserta', 'bulkEditPppdmNamaPeserta']
    ];

    fieldPairs.forEach(([chkId, inputId]) => {
        const chk = document.getElementById(chkId);
        const inp = document.getElementById(inputId);
        if (chk) chk.checked = false;
        if (inp) inp.disabled = true;
    });

    const peringkatEl = document.getElementById('bulkEditPppdmPeringkat');
    const pencapaianEl = document.getElementById('bulkEditPppdmPencapaian');
    const pesertaEl = document.getElementById('bulkEditPppdmNamaPeserta');
    if (peringkatEl) peringkatEl.value = 'PENYERTAAN';
    if (pencapaianEl) pencapaianEl.value = '';
    if (pesertaEl) pesertaEl.value = '';
    window.onChangeBulkEditPppdmPeringkat();

    const countBadge = document.getElementById('bulkEditSelectedCountBadge');
    const breakdownText = document.getElementById('bulkEditBreakdownText');
    if (countBadge) countBadge.textContent = `${selectedRecords.length} REKOD`;
    if (breakdownText) breakdownText.textContent = `${selectedRecords.length} REKOD PENCAPAIAN DIPILIH`;

    const modal = document.getElementById('modalBulkEditPencapaianPppdm');
    if (modal) modal.classList.remove('hidden');
};

window.closeModalBulkEditPencapaianPppdm = function() {
    const modal = document.getElementById('modalBulkEditPencapaianPppdm');
    if (modal) modal.classList.add('hidden');
};

window.simpanBulkEditPencapaianPppdm = async function() {
    if (!isPppdmAdminUser() || bulkEditPencapaianSubmitBusy) return;

    const selectedRecords = allPencapaianRecords.filter(r => selectedPppdmPencapaianIds.has(String(r.id)));
    if (selectedRecords.length === 0) {
        Swal.fire('TIADA REKOD DIPILIH', 'SILA PILIH REKOD TERLEBIH DAHULU.', 'warning');
        return;
    }

    const chkProgram = Boolean(document.getElementById('chkBulkPppdmProgram')?.checked);
    const chkPeringkat = Boolean(document.getElementById('chkBulkPppdmPeringkat')?.checked);
    const chkPencapaian = Boolean(document.getElementById('chkBulkPppdmPencapaian')?.checked);
    const chkTahun = Boolean(document.getElementById('chkBulkPppdmTahun')?.checked);
    const chkPeserta = Boolean(document.getElementById('chkBulkPppdmNamaPeserta')?.checked);

    const updatePayload = {};
    const changedLabels = [];

    if (chkProgram) {
        const programId = parseInt(document.getElementById('bulkEditPppdmProgramId')?.value || '', 10);
        if (Number.isNaN(programId)) {
            Swal.fire('PERTANDINGAN DIPERLUKAN', 'SILA PILIH PERTANDINGAN BAHARU ATAU NYAHTANDA KOTAK SEMAK PERTANDINGAN.', 'warning');
            return;
        }
        updatePayload.program_id = programId;
        changedLabels.push('PERTANDINGAN');
    }

    if (chkPeringkat) {
        const rawPeringkat = toUpperText(document.getElementById('bulkEditPppdmPeringkat')?.value, 'PENYERTAAN');
        const normalizedPeringkat = ALLOWED_PPPDM_PERINGKAT.includes(rawPeringkat) ? rawPeringkat : 'PENYERTAAN';
        updatePayload.peringkat = normalizedPeringkat;
        changedLabels.push(`PERINGKAT (${normalizedPeringkat})`);
        if (normalizedPeringkat === 'PENYERTAAN' && !chkPencapaian) {
            updatePayload.pencapaian = '';
        }
    }

    if (chkPencapaian) {
        const pencapaianVal = toUpperText(document.getElementById('bulkEditPppdmPencapaian')?.value);
        const effectivePeringkat = updatePayload.peringkat || '';
        if (ALLOWED_PPPDM_PERINGKAT.includes(effectivePeringkat) && !pencapaianVal) {
            Swal.fire('PENCAPAIAN DIPERLUKAN', 'SILA ISI TAHAP PENCAPAIAN BAGI PERINGKAT NEGERI ATAU KEBANGSAAN.', 'warning');
            return;
        }
        if (!chkPeringkat && pencapaianVal && selectedRecords.some(r => !ALLOWED_PPPDM_PERINGKAT.includes(r.peringkat))) {
            Swal.fire('PERINGKAT DIPERLUKAN', 'TANDAKAN JUGA PERINGKAT (NEGERI / KEBANGSAAN) APABILA MENGEMAS KINI REKOD PENYERTAAN SAHAJA.', 'warning');
            return;
        }
        updatePayload.pencapaian = pencapaianVal;
        changedLabels.push(`PENCAPAIAN (${pencapaianVal || 'PENYERTAAN'})`);
    }

    if (chkTahun) {
        const tahunVal = parseInt(document.getElementById('bulkEditPppdmTahun')?.value || '', 10);
        if (Number.isNaN(tahunVal)) {
            Swal.fire('TAHUN TIDAK SAH', 'SILA PILIH TAHUN REKOD YANG SAH.', 'warning');
            return;
        }
        updatePayload.tahun = tahunVal;
        changedLabels.push(`TAHUN (${tahunVal})`);
    }

    if (chkPeserta) {
        const pesertaVal = toUpperText(document.getElementById('bulkEditPppdmNamaPeserta')?.value);
        updatePayload.nama_peserta = pesertaVal;
        changedLabels.push('NAMA PESERTA');
    }

    if (Object.keys(updatePayload).length === 0) {
        Swal.fire('TIADA MEDAN DIPILIH', 'SILA TANDAKAN SEKURANG-KURANGNYA SATU MEDAN UNTUK DIKEMAS KINI.', 'warning');
        return;
    }

    if (chkProgram || chkTahun) {
        const selectedIdSet = new Set(selectedRecords.map(r => String(r.id)));
        const plannedKeys = new Set();
        for (const rec of selectedRecords) {
            const targetKod = toUpperText(rec.kod_sekolah);
            const targetProgId = chkProgram ? updatePayload.program_id : Number(rec.program_id);
            const targetYear = chkTahun ? updatePayload.tahun : Number(rec.tahun);
            const compositeKey = `${targetKod}|${targetProgId}|${targetYear}`;

            if (plannedKeys.has(compositeKey)) {
                Swal.fire('REKOD BERTINDIH', `TERDAPAT LEBIH DARIPADA SATU REKOD DIPILIH UNTUK SEKOLAH ${targetKod} PADA PERTANDINGAN & TAHUN YANG SAMA.`, 'warning');
                return;
            }
            plannedKeys.add(compositeKey);

            const conflictInDb = allPencapaianRecords.find(
                other =>
                    !selectedIdSet.has(String(other.id)) &&
                    toUpperText(other.kod_sekolah) === targetKod &&
                    Number(other.program_id) === targetProgId &&
                    Number(other.tahun) === targetYear
            );
            if (conflictInDb) {
                Swal.fire('REKOD BERTINDIH', `SEKOLAH ${targetKod} SUDAH MEMPUNYAI REKOD UNTUK PERTANDINGAN & TAHUN SASARAN.`, 'warning');
                return;
            }
        }
    }

    const confirmRes = await Swal.fire({
        title: 'SAHKAN EDIT PUKAL?',
        text: `KEMAS KINI ${selectedRecords.length} REKOD (${changedLabels.join(', ')})?`,
        icon: 'question',
        showCancelButton: true,
        confirmButtonColor: '#4f46e5',
        confirmButtonText: 'YA, KEMAS KINI PUKAL',
        cancelButtonText: 'BATAL'
    });

    if (!confirmRes || !confirmRes.isConfirmed) return;

    const targetIds = selectedRecords.map(r => r.id);
    const btn = document.getElementById('btnSimpanBulkEditPppdmPencapaian');
    bulkEditPencapaianSubmitBusy = true;
    if (btn) btn.disabled = true;

    try {
        const { data: updatedRows, error } = await db
            .from('smpid_pppdm_penyertaan')
            .update(updatePayload)
            .in('id', targetIds)
            .select('id');

        if (error) throw error;
        if (!Array.isArray(updatedRows) || updatedRows.length === 0) {
            throw new Error('PELAYAN TIDAK MENGESAHKAN KEMAS KINI PUKAL.');
        }

        selectedPppdmPencapaianIds.clear();
        if (chkTahun && updatePayload.tahun) {
            syncActiveYearToRecord(updatePayload.tahun);
        }

        window.closeModalBulkEditPencapaianPppdm();
        await fetchData();

        Swal.fire({
            icon: 'success',
            title: 'EDIT PUKAL BERJAYA',
            text: `${updatedRows.length} REKOD TELAH BERJAYA DIKEMAS KINI.`,
            timer: 1800,
            showConfirmButton: false
        });
    } catch (err) {
        Swal.fire('RALAT EDIT PUKAL', toUpperText(err && err.message, 'GAGAL MENGEMAS KINI REKOD SECARA PUKAL.'), 'error');
    } finally {
        bulkEditPencapaianSubmitBusy = false;
        if (btn) btn.disabled = false;
    }
};