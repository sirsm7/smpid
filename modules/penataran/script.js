/**
 * PENATARAN DIGITAL CONTROLLER (V2.0 - AUTO-SAVE EDITION)
 * Logik pemarkahan dinamik, janaan UI rubrik, carta radar, dan enjin auto-simpan.
 * KEMASKINI: Input Bil. Guru dan Bil. Murid kini disimpan terus ke jadual Penataran.
 * KEMASKINI: Logik Daerah Dinamik disuntik pada Initialization.
 */

import {
    PenataranService,
    PENATARAN_SCHEMA_VERSION,
    LIBAT_URUS_MAX_SCORE,
    PPPDM_PENYERTAAN_MAX_SCORE,
    PPPDM_PENCAPAIAN_MAX_SCORE,
    calculatePppdmPenyertaanScore,
    calculatePppdmPencapaianScore,
    getCurrentPenataranYear
} from '/js/services/penataran.service.js';
import { SchoolService } from '/js/services/school.service.js';
import { APP_CONFIG } from '/js/config/app.config.js';

const initialActiveYear = getCurrentPenataranYear();
let radarChartInstance = null;
let autoSaveTimeout = null;
let guruCertDebounceTimeout = null;
let hasCurrentYearRecord = false;
let selectedGuruCertViewYear = initialActiveYear - 1;
let availableGuruCertYears = [initialActiveYear, initialActiveYear - 1];
let latestGuruCertStats = {
    blocked: true,
    reason: 'BIL_GURU_ZERO',
    targetYear: initialActiveYear - 1,
    evaluationYear: initialActiveYear - 1,
    isEvaluationYear: true,
    bilGuru: 0,
    totalCertCount: 0,
    breakdown: [],
    totalPoints: 0,
    maxPoints: 51,
    pointsPercent: 0,
    averagePercent: 0,
    medianPercent: 0,
    score: 0
};
let viewedGuruCertStats = {
    ...latestGuruCertStats
};
let latestLibatUrusCriteria = {
    kod_sekolah: '',
    assessmentYear: initialActiveYear,
    targetYear: initialActiveYear - 1,
    hasReport: false,
    count: 0,
    statusLabel: 'TIADA',
    score: 0
};
let latestPppdmCriteria = {
    kod_sekolah: '',
    assessmentYear: initialActiveYear,
    targetYear: initialActiveYear - 1,
    penyertaanCount: 0,
    negeriCount: 0,
    kebangsaanCount: 0,
    penyertaanScore: 0,
    pencapaianScore: 0,
    totalAutoScore: 0,
    programs: []
};

const PENYELARAS_ICT_ITEMS = [
    { key: 'ict_jawatankuasa', label: 'Jawatankuasa' },
    { key: 'ict_mesyuarat', label: 'Mesyuarat Jawatankuasa' },
    { key: 'ict_carta', label: 'Carta Organisasi' },
    { key: 'ict_perancangan', label: 'Perancangan Tahunan' },
    { key: 'ict_myportfolio', label: 'MyPortfolio' }
];

const ADMIN_DELIMA_ITEMS = [
    { key: 'delima_jawatankuasa', label: 'Jawatankuasa' },
    { key: 'delima_mesyuarat', label: 'Mesyuarat Jawatankuasa' },
    { key: 'delima_carta', label: 'Carta Organisasi' },
    { key: 'delima_perancangan', label: 'Perancangan Tahunan' },
    { key: 'delima_myportfolio', label: 'MyPortfolio' }
];

const DCS_OPTIONS = [
    { value: 'BEGINNER_NOVICE', label: 'Beginner Novice', score: 1 },
    { value: 'INTERMEDIATE_ADVANCED', label: 'Intermediate Advanced', score: 2 },
    { value: 'INNOVATOR', label: 'Innovator', score: 3 }
];

const LAMAN_RASMI_OPTIONS = [
    { value: 'TIADA', label: 'TIADA', score: 0 },
    { value: 'ADA', label: 'ADA', score: 1 },
    { value: 'ADA_DELIMA', label: 'ADA dan dimasukkan pautan ke bahagian Ruang Sekolah di Portal DELIMa 3.0', score: 2 },
    { value: 'ADA_DELIMA_INTERAKTIF', label: 'ADA, dimasukkan pautan ke bahagian Ruang Sekolah di Portal DELIMa 3.0, interaktif dan digunakan oleh warga sekolah secara konsisten', score: 3 }
];

const INOVASI_DIGITAL_OPTIONS = [
    { value: 'TIADA', label: 'TIADA', score: 0 },
    { value: 'NEGERI', label: 'Peringkat Negeri', score: 1 },
    { value: 'KEBANGSAAN', label: 'Peringkat Kebangsaan', score: 2 },
    { value: 'ANTARABANGSA', label: 'Peringkat Antarabangsa', score: 3 }
];

const COMPONENT_MAX_SCORES = Object.freeze({
    penyelaras_ict: 15,
    admin_delima: 18,
    ppdm: 9,
    dcs: 3,
    pensijilan: 3,
    keistimewaan: 9,
    total: 57
});

function clearElement(el) {
    if (!el) return;
    while (el.firstChild) {
        el.removeChild(el.firstChild);
    }
}

function setTextById(id, value) {
    const el = document.getElementById(id);
    if (el) el.textContent = String(value ?? '');
}

function getRadioValue(name) {
    const checked = document.querySelector(`input[name="${name}"]:checked`);
    return checked ? checked.value : '';
}

function setRadioValue(name, val) {
    if (val === undefined || val === null || val === '') return;
    const target = document.querySelector(`input[name="${name}"][value="${String(val)}"]`);
    if (target) target.checked = true;
}

function getIntInputValue(id) {
    const el = document.getElementById(id);
    if (!el || el.value === '') return null;
    const parsed = parseInt(el.value, 10);
    return Number.isNaN(parsed) || parsed < 0 ? 0 : parsed;
}

document.addEventListener('DOMContentLoaded', () => {
    setupFormUI();
    initPenataran();
});

async function initPenataran() {
    const kodSekolah = localStorage.getItem(APP_CONFIG.SESSION.USER_KOD);
    if (!kodSekolah) {
        window.location.replace('/index.html');
        return;
    }

    const activeYear = getCurrentPenataranYear();
    setTextById('displayTahunPenataran', activeYear);
    toggleLoadingLocal(true);

    try {
        // 1. Muat Data Asas Sekolah (Auto-fill)
        const schoolData = await SchoolService.getByCode(kodSekolah);
        if (schoolData) {
            
            // --- LOGIK DAERAH DINAMIK ---
            let namaDaerah = schoolData.daerah ? schoolData.daerah.toUpperCase() : '';
            // Rujukan sandaran (fallback) sekiranya ini adalah log masuk PPD
            if (!namaDaerah && APP_CONFIG.PPD_MAPPING[kodSekolah]) {
                namaDaerah = APP_CONFIG.PPD_MAPPING[kodSekolah].toUpperCase();
            }
            if (!namaDaerah) namaDaerah = "TIADA REKOD";

            const headerDaerahEl = document.getElementById('headerDaerah');
            if (headerDaerahEl) headerDaerahEl.innerText = `PPD ${namaDaerah}`;

            const pkgDisplayEl = document.getElementById('pkgDisplay');
            if (pkgDisplayEl) pkgDisplayEl.value = `PPD ${namaDaerah}`;

            const pdfHeaderDaerahEl = document.getElementById('pdf-header-daerah');
            if (pdfHeaderDaerahEl) pdfHeaderDaerahEl.innerText = `PEJABAT PENDIDIKAN DAERAH ${namaDaerah}`;
            // -----------------------------

            document.getElementById('namaSekolah').value = schoolData.nama_sekolah || '';
            document.getElementById('kodSekolah').value = schoolData.kod_sekolah || '';
            document.getElementById('bilGuru').value = schoolData.bil_guru || ''; 
            document.getElementById('bilMurid').value = schoolData.bil_murid || ''; 
            document.getElementById('pgbNama').value = schoolData.nama_pgb || '';
            document.getElementById('pgbId').value = schoolData.emel_delima_pgb || '';
            document.getElementById('pgbTel').value = schoolData.no_telefon_pgb || '';
            const gpkNamaEl = document.getElementById('gpkNama');
            if (gpkNamaEl) {
                gpkNamaEl.value = schoolData.nama_gpk || '';
                gpkNamaEl.classList.add('wrap-safe');
            }
            const gpkIdEl = document.getElementById('gpkId');
            if (gpkIdEl) {
                gpkIdEl.value = schoolData.emel_delima_gpk || '';
                gpkIdEl.classList.add('wrap-safe');
            }
            const gpkTelEl = document.getElementById('gpkTel');
            if (gpkTelEl) {
                gpkTelEl.value = schoolData.no_telefon_gpk || '';
                gpkTelEl.classList.add('wrap-safe');
            }
            document.getElementById('gpictNama').value = schoolData.nama_gpict || '';
            document.getElementById('gpictId').value = schoolData.emel_delima_gpict || '';
            document.getElementById('gpictTel').value = schoolData.no_telefon_gpict || '';
            document.getElementById('gpdelimaNama').value = schoolData.nama_admin_delima || '';
            document.getElementById('gpdelimaId').value = schoolData.emel_delima_admin_delima || '';
            document.getElementById('gpdelimaTel').value = schoolData.no_telefon_admin_delima || '';
            
            const pdfNamaPGB = document.getElementById('pdf-namaPGB');
            if (pdfNamaPGB) pdfNamaPGB.innerText = schoolData.nama_pgb || "Pengetua / Guru Besar";
        }

        document.getElementById('bilGuru').addEventListener('input', () => {
            clearTimeout(guruCertDebounceTimeout);
            guruCertDebounceTimeout = setTimeout(async () => {
                await refreshGuruCertifications(kodSekolah, true);
                calculateScore();
            }, 400);
        });
        document.getElementById('bilMurid').addEventListener('input', () => calculateScore());

        const existingReport = await PenataranService.getBySchool(kodSekolah, activeYear);
        const sb = document.getElementById('statusBar');
        const slu = document.getElementById('statusLastUpdate');
        if (existingReport) {
            hasCurrentYearRecord = true;
            if (sb) sb.classList.remove('hidden');
            if (slu) slu.textContent = new Date(existingReport.updated_at).toLocaleString('ms-MY');

            if (existingReport.bil_guru !== null && existingReport.bil_guru !== undefined) {
                document.getElementById('bilGuru').value = existingReport.bil_guru;
            }
            if (existingReport.bil_murid !== null && existingReport.bil_murid !== undefined) {
                document.getElementById('bilMurid').value = existingReport.bil_murid;
            }

            const dimData = existingReport.skor_dimensi;
            if (dimData && dimData.jawapan) {
                hydrateSavedAnswers(dimData.jawapan);
            }
            if (dimData && dimData.libat_urus_delima) {
                latestLibatUrusCriteria = {
                    ...latestLibatUrusCriteria,
                    ...dimData.libat_urus_delima
                };
            }
            if (dimData && dimData.pppdm_auto) {
                latestPppdmCriteria = {
                    ...latestPppdmCriteria,
                    ...dimData.pppdm_auto
                };
            }
        } else {
            hasCurrentYearRecord = false;
            if (sb) sb.classList.add('hidden');
        }

        await Promise.all([
            refreshGuruCertifications(kodSekolah, false),
            refreshLibatUrusCriteria(kodSekolah, activeYear),
            refreshPppdmCriteria(kodSekolah, activeYear)
        ]);
        calculateScore(true);
    } catch (e) {
        Swal.fire('Amaran Sistem', 'Tidak dapat menarik profil penuh. Anda boleh teruskan pengisian.', 'warning');
    } finally {
        toggleLoadingLocal(false);
    }
}

function createBinaryOptionCard(item) {
    const card = document.createElement('div');
    card.className = 'bg-slate-50 p-4 rounded-2xl flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 border border-slate-100 hover:bg-slate-100/80 transition';

    const title = document.createElement('span');
    title.className = 'text-sm font-bold text-slate-700 leading-snug';
    title.textContent = item.label;

    const btnGroup = document.createElement('div');
    btnGroup.className = 'flex items-center gap-2 shrink-0 w-full sm:w-auto';

    ['ADA', 'TIADA'].forEach((choice) => {
        const label = document.createElement('label');
        label.className = 'cursor-pointer flex-1 sm:flex-initial';

        const input = document.createElement('input');
        input.type = 'radio';
        input.name = item.key;
        input.value = choice;
        input.className = 'hidden peer';
        input.addEventListener('change', () => calculateScore());

        const pill = document.createElement('div');
        const activeStyle = choice === 'ADA'
            ? 'peer-checked:bg-emerald-600 peer-checked:border-emerald-600 hover:border-emerald-400'
            : 'peer-checked:bg-slate-700 peer-checked:border-slate-700 hover:border-slate-400';
        pill.className = `score-btn-content min-h-[44px] px-5 py-2.5 flex items-center justify-center rounded-xl border-2 border-slate-200 bg-white text-slate-500 font-black text-xs tracking-wider peer-checked:text-white shadow-sm transition-all ${activeStyle}`;
        pill.textContent = choice;

        label.appendChild(input);
        label.appendChild(pill);
        btnGroup.appendChild(label);
    });

    card.appendChild(title);
    card.appendChild(btnGroup);
    return card;
}

function createNumberField(id, labelText, placeholderText = '0') {
    const wrapper = document.createElement('div');
    wrapper.className = 'min-w-0';

    const label = document.createElement('label');
    label.setAttribute('for', id);
    label.className = 'block text-xs font-bold text-slate-600 mb-1.5 leading-snug';
    label.textContent = labelText;

    const input = document.createElement('input');
    input.type = 'number';
    input.id = id;
    input.min = '0';
    input.step = '1';
    input.placeholder = placeholderText;
    input.className = 'input-field min-h-[44px] bg-white font-bold text-slate-800';
    input.addEventListener('input', () => calculateScore());

    wrapper.appendChild(label);
    wrapper.appendChild(input);
    return wrapper;
}

function createVerticalRadioGroup(name, options) {
    const list = document.createElement('div');
    list.className = 'grid gap-2.5';

    options.forEach((opt) => {
        const label = document.createElement('label');
        label.className = 'cursor-pointer block';

        const input = document.createElement('input');
        input.type = 'radio';
        input.name = name;
        input.value = opt.value;
        input.className = 'hidden peer';
        input.addEventListener('change', () => calculateScore());

        const box = document.createElement('div');
        box.className = 'min-h-[44px] p-3.5 rounded-xl border-2 border-slate-200 bg-white text-slate-700 text-xs font-bold leading-relaxed flex items-center gap-3 hover:border-emerald-300 peer-checked:border-emerald-600 peer-checked:bg-emerald-50 peer-checked:text-emerald-900 peer-checked:[&_.option-dot]:border-emerald-600 peer-checked:[&_.option-dot]:bg-emerald-600 peer-checked:[&_.option-tick]:opacity-100 peer-checked:[&_.option-tick]:scale-100 transition-all shadow-sm';

        const dot = document.createElement('span');
        dot.className = 'option-dot w-5 h-5 rounded-full border-2 border-slate-300 flex-shrink-0 bg-white flex items-center justify-center transition-all';

        const tickIcon = document.createElement('i');
        tickIcon.className = 'option-tick fas fa-check text-[10px] text-white opacity-0 scale-50 transition-all';
        dot.appendChild(tickIcon);

        const textSpan = document.createElement('span');
        textSpan.className = 'wrap-safe';
        textSpan.textContent = opt.label;

        box.appendChild(dot);
        box.appendChild(textSpan);
        label.appendChild(input);
        label.appendChild(box);
        list.appendChild(label);
    });

    return list;
}

function setupFormUI() {
    const ictContainer = document.getElementById('container-penyelaras-ict');
    if (ictContainer) {
        clearElement(ictContainer);
        const frag = document.createDocumentFragment();
        PENYELARAS_ICT_ITEMS.forEach((item) => frag.appendChild(createBinaryOptionCard(item)));
        ictContainer.appendChild(frag);
    }

    const delimaContainer = document.getElementById('container-admin-delima');
    if (delimaContainer) {
        clearElement(delimaContainer);
        const frag = document.createDocumentFragment();
        ADMIN_DELIMA_ITEMS.forEach((item) => frag.appendChild(createBinaryOptionCard(item)));
        delimaContainer.appendChild(frag);
    }

    const ppdmContainer = document.getElementById('container-ppdm');
    if (ppdmContainer) {
        clearElement(ppdmContainer);
        const frag = document.createDocumentFragment();

        const autoPenyertaanHost = document.createElement('div');
        autoPenyertaanHost.id = 'container-ppdm-penyertaan-auto';
        autoPenyertaanHost.className = 'min-w-0';
        frag.appendChild(autoPenyertaanHost);

        const autoPencapaianHost = document.createElement('div');
        autoPencapaianHost.id = 'container-ppdm-pencapaian-auto';
        autoPencapaianHost.className = 'min-w-0';
        frag.appendChild(autoPencapaianHost);

        const cardBukanPpdm = document.createElement('div');
        cardBukanPpdm.className = 'bg-slate-50 p-5 rounded-2xl border border-slate-100 space-y-4';

        const topBukanRow = document.createElement('div');
        topBukanRow.className = 'flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4';
        const hBukan = document.createElement('h5');
        hBukan.className = 'text-sm font-black text-slate-800';
        hBukan.textContent = 'Penyertaan BUKAN PPDM Tahun Sebelum';

        const btnGroupBukan = document.createElement('div');
        btnGroupBukan.className = 'flex items-center gap-2 shrink-0 w-full sm:w-auto';
        ['ADA', 'TIADA'].forEach((choice) => {
            const lbl = document.createElement('label');
            lbl.className = 'cursor-pointer flex-1 sm:flex-initial';
            const inp = document.createElement('input');
            inp.type = 'radio';
            inp.name = 'bukan_ppdm_status';
            inp.value = choice;
            inp.className = 'hidden peer';
            inp.addEventListener('change', () => {
                toggleBukanPpdmFields(choice === 'ADA');
                calculateScore();
            });
            const pill = document.createElement('div');
            const activeStyle = choice === 'ADA'
                ? 'peer-checked:bg-emerald-600 peer-checked:border-emerald-600 hover:border-emerald-400'
                : 'peer-checked:bg-slate-700 peer-checked:border-slate-700 hover:border-slate-400';
            pill.className = `score-btn-content min-h-[44px] px-5 py-2.5 flex items-center justify-center rounded-xl border-2 border-slate-200 bg-white text-slate-500 font-black text-xs tracking-wider peer-checked:text-white shadow-sm transition-all ${activeStyle}`;
            pill.textContent = choice;
            lbl.appendChild(inp);
            lbl.appendChild(pill);
            btnGroupBukan.appendChild(lbl);
        });
        topBukanRow.appendChild(hBukan);
        topBukanRow.appendChild(btnGroupBukan);
        cardBukanPpdm.appendChild(topBukanRow);

        const subBukanBox = document.createElement('div');
        subBukanBox.id = 'bukanPpdmConditionalBox';
        subBukanBox.className = 'hidden-section pt-4 border-t border-slate-200 space-y-3';
        const subBukanTitle = document.createElement('p');
        subBukanTitle.className = 'text-xs font-black text-amber-800 uppercase tracking-wide';
        subBukanTitle.textContent = 'Pencapaian Tertinggi Penyertaan Selain Pertandingan Pemerkasaan Digital Murid (Yang Tertinggi)';
        const gridBukan = document.createElement('div');
        gridBukan.className = 'grid grid-cols-1 sm:grid-cols-3 gap-3';
        gridBukan.appendChild(createNumberField('bukan_ppdm_negeri', 'Negeri (Bilangan)', '0'));
        gridBukan.appendChild(createNumberField('bukan_ppdm_kebangsaan', 'Kebangsaan (Bilangan)', '0'));
        gridBukan.appendChild(createNumberField('bukan_ppdm_antarabangsa', 'Antarabangsa (Bilangan)', '0'));
        subBukanBox.appendChild(subBukanTitle);
        subBukanBox.appendChild(gridBukan);
        cardBukanPpdm.appendChild(subBukanBox);
        frag.appendChild(cardBukanPpdm);

        ppdmContainer.appendChild(frag);
        renderPppdmAutoSummaryUI(latestPppdmCriteria, false);
    }

    const dcsContainer = document.getElementById('container-dcs');
    if (dcsContainer) {
        clearElement(dcsContainer);
        const frag = document.createDocumentFragment();
        const cardDcs = document.createElement('div');
        cardDcs.className = 'bg-slate-50 p-5 rounded-2xl border border-slate-100 space-y-3';
        const hDcs = document.createElement('h5');
        hDcs.className = 'text-sm font-black text-slate-800';
        hDcs.textContent = 'Pencapaian Tahun Sebelum Digital Competency Score (DCS)';
        cardDcs.appendChild(hDcs);
        cardDcs.appendChild(createVerticalRadioGroup('dcs_tahun_sebelum', DCS_OPTIONS));
        frag.appendChild(cardDcs);
        dcsContainer.appendChild(frag);
    }

    const pensijilanContainer = document.getElementById('container-pensijilan');
    if (pensijilanContainer) {
        clearElement(pensijilanContainer);
        const frag = document.createDocumentFragment();
        const cardPensijilan = document.createElement('div');
        cardPensijilan.className = 'bg-slate-50 p-5 rounded-2xl border border-slate-100 space-y-3';
        const hCert = document.createElement('h5');
        hCert.className = 'text-sm font-black text-slate-800';
        hCert.textContent = 'Pensijilan Guru (Semakan Kemajuan & Penilaian Tahun Sebelum)';
        const certContainer = document.createElement('div');
        certContainer.id = 'pensijilanGuruSummaryBox';
        cardPensijilan.appendChild(hCert);
        cardPensijilan.appendChild(certContainer);
        frag.appendChild(cardPensijilan);
        pensijilanContainer.appendChild(frag);
    }

    const keistimewaanContainer = document.getElementById('container-keistimewaan');
    if (keistimewaanContainer) {
        clearElement(keistimewaanContainer);
        const frag = document.createDocumentFragment();

        const cardLaman = document.createElement('div');
        cardLaman.className = 'bg-slate-50 p-5 rounded-2xl border border-slate-100 space-y-3';
        const hLaman = document.createElement('h5');
        hLaman.className = 'text-sm font-black text-slate-800';
        hLaman.textContent = 'Pembinaan Laman Rasmi Sekolah';
        cardLaman.appendChild(hLaman);
        cardLaman.appendChild(createVerticalRadioGroup('laman_rasmi_sekolah', LAMAN_RASMI_OPTIONS));
        frag.appendChild(cardLaman);

        const cardInovasi = document.createElement('div');
        cardInovasi.className = 'bg-slate-50 p-5 rounded-2xl border border-slate-100 space-y-3';
        const hInovasi = document.createElement('h5');
        hInovasi.className = 'text-sm font-black text-slate-800';
        hInovasi.textContent = 'Penyertaan dalam pertandingan Inovasi Digital Pendidikan';
        cardInovasi.appendChild(hInovasi);
        cardInovasi.appendChild(createVerticalRadioGroup('inovasi_digital_pendidikan', INOVASI_DIGITAL_OPTIONS));
        frag.appendChild(cardInovasi);

        frag.appendChild(createBinaryOptionCard({
            key: 'anugerah_bstp_sstp',
            label: 'Pencapaian dan Anugerah Pendigitalan Sekolah Anjuran BSTP atau SSTP untuk tahun semasa'
        }));

        keistimewaanContainer.appendChild(frag);
    }
}

function toggleBukanPpdmFields(show) {
    const box = document.getElementById('bukanPpdmConditionalBox');
    if (!box) return;
    if (show) {
        box.classList.remove('hidden-section');
    } else {
        box.classList.add('hidden-section');
        ['bukan_ppdm_negeri', 'bukan_ppdm_kebangsaan', 'bukan_ppdm_antarabangsa'].forEach((id) => {
            const el = document.getElementById(id);
            if (el) el.value = '';
        });
    }
}

async function refreshGuruCertifications(kodSekolah, notifyUserOnZero = false) {
    const bilGuru = getIntInputValue('bilGuru') || 0;
    const currentYear = getCurrentPenataranYear();
    const evaluationYear = currentYear - 1;

    try {
        const [yearsList, evalStats] = await Promise.all([
            PenataranService.getGuruCertAvailableYears(kodSekolah, currentYear),
            PenataranService.getGuruCertStatsPreviousYear(kodSekolah, bilGuru, currentYear)
        ]);
        availableGuruCertYears = Array.isArray(yearsList) && yearsList.length > 0
            ? yearsList
            : [currentYear, evaluationYear];
        latestGuruCertStats = evalStats;
    } catch {
        availableGuruCertYears = [currentYear, evaluationYear];
        latestGuruCertStats = {
            blocked: bilGuru <= 0,
            reason: bilGuru <= 0 ? 'BIL_GURU_ZERO' : 'FETCH_ERROR',
            targetYear: evaluationYear,
            evaluationYear,
            isEvaluationYear: true,
            bilGuru,
            totalCertCount: 0,
            breakdown: [],
            totalPoints: 0,
            maxPoints: 51,
            pointsPercent: 0,
            averagePercent: 0,
            medianPercent: 0,
            score: 0
        };
    }

    if (!availableGuruCertYears.includes(selectedGuruCertViewYear)) {
        selectedGuruCertViewYear = evaluationYear;
    }

    if (selectedGuruCertViewYear === evaluationYear) {
        viewedGuruCertStats = latestGuruCertStats;
    } else {
        try {
            viewedGuruCertStats = await PenataranService.getGuruCertStatsByYear(
                kodSekolah,
                bilGuru,
                selectedGuruCertViewYear,
                currentYear
            );
        } catch {
            viewedGuruCertStats = {
                ...latestGuruCertStats,
                targetYear: selectedGuruCertViewYear,
                isEvaluationYear: false
            };
        }
    }

    renderGuruCertSummaryUI(viewedGuruCertStats, notifyUserOnZero);
}

async function handleGuruCertYearChange(newYear) {
    const parsedYear = parseInt(newYear, 10);
    if (Number.isNaN(parsedYear)) return;

    selectedGuruCertViewYear = parsedYear;
    const currentYear = getCurrentPenataranYear();
    const evaluationYear = currentYear - 1;
    const bilGuru = getIntInputValue('bilGuru') || 0;
    const kodSekolahEl = document.getElementById('kodSekolah');
    const kodSekolah = kodSekolahEl && kodSekolahEl.value
        ? kodSekolahEl.value
        : (localStorage.getItem(APP_CONFIG.SESSION.USER_KOD) || '');

    if (selectedGuruCertViewYear === evaluationYear) {
        viewedGuruCertStats = latestGuruCertStats;
        renderGuruCertSummaryUI(viewedGuruCertStats, false);
        return;
    }

    try {
        viewedGuruCertStats = await PenataranService.getGuruCertStatsByYear(
            kodSekolah,
            bilGuru,
            selectedGuruCertViewYear,
            currentYear
        );
    } catch {
        viewedGuruCertStats = {
            blocked: bilGuru <= 0,
            reason: bilGuru <= 0 ? 'BIL_GURU_ZERO' : 'FETCH_ERROR',
            targetYear: selectedGuruCertViewYear,
            evaluationYear,
            isEvaluationYear: false,
            bilGuru,
            totalCertCount: 0,
            breakdown: [],
            totalPoints: 0,
            maxPoints: 51,
            pointsPercent: 0,
            averagePercent: 0,
            medianPercent: 0,
            score: 0
        };
    }

    renderGuruCertSummaryUI(viewedGuruCertStats, false);
}

function renderGuruCertSummaryUI(stats, notifyUserOnZero) {
    const container = document.getElementById('pensijilanGuruSummaryBox');
    if (!container) return;
    clearElement(container);

    const currentYear = getCurrentPenataranYear();
    const evaluationYear = stats.evaluationYear || (currentYear - 1);
    const activeViewYear = stats.targetYear || selectedGuruCertViewYear || evaluationYear;
    const isEvalYear = activeViewYear === evaluationYear;

    const filterBar = document.createElement('div');
    filterBar.className = 'flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white p-3.5 rounded-xl border border-slate-200 mb-3';

    const filterLabelGroup = document.createElement('div');
    filterLabelGroup.className = 'space-y-1';

    const filterLabel = document.createElement('label');
    filterLabel.setAttribute('for', 'pensijilanGuruYearSelect');
    filterLabel.className = 'block text-xs font-black text-slate-700';
    filterLabel.textContent = 'Pilih Tahun Semakan Kemajuan Pensijilan';

    const modeBadge = document.createElement('span');
    modeBadge.className = isEvalYear
        ? 'inline-block px-2.5 py-0.5 rounded-md text-[10px] font-black uppercase tracking-wider bg-emerald-100 text-emerald-800 border border-emerald-200'
        : 'inline-block px-2.5 py-0.5 rounded-md text-[10px] font-black uppercase tracking-wider bg-amber-100 text-amber-800 border border-amber-200';
    modeBadge.textContent = isEvalYear
        ? `Tahun Penilaian Rasmi (${evaluationYear})`
        : `Paparan Semakan Sahaja — Markah Kekal Tahun ${evaluationYear}`;

    filterLabelGroup.appendChild(filterLabel);
    filterLabelGroup.appendChild(modeBadge);

    const yearSelect = document.createElement('select');
    yearSelect.id = 'pensijilanGuruYearSelect';
    yearSelect.className = 'min-h-[44px] px-3.5 py-2 rounded-xl border-2 border-slate-200 bg-slate-50 text-xs font-black text-slate-800 focus:border-emerald-600 outline-none cursor-pointer shrink-0';

    const yearsToRender = availableGuruCertYears.includes(activeViewYear)
        ? availableGuruCertYears
        : [activeViewYear, ...availableGuruCertYears].sort((a, b) => b - a);

    yearsToRender.forEach((yr) => {
        const opt = document.createElement('option');
        opt.value = String(yr);
        opt.textContent = yr === evaluationYear
            ? `Tahun ${yr} (Tahun Penilaian)`
            : `Tahun ${yr}`;
        if (yr === activeViewYear) {
            opt.selected = true;
        }
        yearSelect.appendChild(opt);
    });

    yearSelect.addEventListener('change', (e) => {
        handleGuruCertYearChange(e.target.value);
    });

    filterBar.appendChild(filterLabelGroup);
    filterBar.appendChild(yearSelect);
    container.appendChild(filterBar);

    if (stats.blocked) {
        const alertBox = document.createElement('div');
        alertBox.className = 'p-4 rounded-xl bg-amber-50 border border-amber-300 text-amber-900 space-y-3';

        const msgP = document.createElement('p');
        msgP.className = 'text-xs font-bold leading-relaxed';
        msgP.textContent = 'Bilangan guru pada bahagian Maklumat Asas & Personel adalah 0. Sistem tidak membuat sebarang kiraan pensijilan. Sila kemaskini bahagian bilangan guru terlebih dahulu.';

        const jumpBtn = document.createElement('button');
        jumpBtn.type = 'button';
        jumpBtn.className = 'min-h-[40px] px-4 py-2 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold transition inline-flex items-center gap-2';
        jumpBtn.textContent = 'Kemaskini Bilangan Guru';
        jumpBtn.addEventListener('click', () => {
            window.switchTab('tab-maklumat', document.getElementById('nav-maklumat'));
            const bilGuruInput = document.getElementById('bilGuru');
            if (bilGuruInput) bilGuruInput.focus();
        });

        alertBox.appendChild(msgP);
        alertBox.appendChild(jumpBtn);
        container.appendChild(alertBox);

        if (notifyUserOnZero) {
            Swal.fire({
                icon: 'warning',
                title: 'Bilangan Guru Diperlukan',
                text: 'Sila kemaskini bahagian bilangan guru pada Maklumat Asas & Personel terlebih dahulu sebelum sistem mengira pensijilan guru.',
                confirmButtonColor: '#d97706'
            });
        }
        return;
    }

    const totalPoints = Number(stats.totalPoints ?? 0);
    const maxPoints = Number(stats.maxPoints ?? 51);
    const pointsPercent = Number(stats.pointsPercent ?? (maxPoints > 0 ? (totalPoints / maxPoints) * 100 : 0));
    const totalCertCount = Number(
        stats.totalCertCount ?? (stats.breakdown || []).reduce((sum, item) => sum + (Number(item.jumlah) || 0), 0)
    );
    const evalTotalPoints = Number(latestGuruCertStats.totalPoints ?? 0);

    const metaP = document.createElement('p');
    metaP.className = 'text-xs text-slate-600 font-medium leading-relaxed';
    metaP.textContent = isEvalYear
        ? `Kiraan automatik rekod pensijilan GURU tahun ${activeViewYear} (Tahun Penilaian Rasmi) bagi ${stats.bilGuru} orang guru. Jumlah mata terkumpul 17 pensijilan: ${totalPoints} mata (Julat: 1–4 = 1, 5–9 = 2, ≥10 = 3) — Markah Penilaian: ${stats.score} / 3.`
        : `Paparan kemajuan rekod pensijilan GURU tahun ${activeViewYear} bagi ${stats.bilGuru} orang guru. Jumlah mata terkumpul tahun ${activeViewYear}: ${totalPoints} mata (Julat: 1–4 = 1, 5–9 = 2, ≥10 = 3) — Simulasi: ${stats.score} / 3. Markah penilaian rasmi kekal dikira daripada tahun ${evaluationYear}: ${evalTotalPoints} mata (${latestGuruCertStats.score} / 3).`;
    container.appendChild(metaP);

    const tableWrap = document.createElement('div');
    tableWrap.className = 'overflow-x-auto rounded-xl border border-slate-200 bg-white mt-2';

    const table = document.createElement('table');
    table.className = 'w-full text-xs text-left';

    const thead = document.createElement('thead');
    thead.className = 'bg-slate-100 text-[10px] font-black uppercase text-slate-500 border-b border-slate-200';
    const headTr = document.createElement('tr');
    ['Sijil Profesional Guru', 'Bilangan', 'Peratus (%)', 'Mata (0–3)'].forEach((heading, idx) => {
        const th = document.createElement('th');
        th.className = idx === 0 ? 'px-4 py-2.5' : 'px-4 py-2.5 text-center';
        th.textContent = heading;
        headTr.appendChild(th);
    });
    thead.appendChild(headTr);
    table.appendChild(thead);

    const tbody = document.createElement('tbody');
    tbody.className = 'divide-y divide-slate-100';
    (stats.breakdown || []).forEach((item) => {
        const tr = document.createElement('tr');
        const tdNama = document.createElement('td');
        tdNama.className = 'px-4 py-2 font-semibold text-slate-700';
        tdNama.textContent = item.nama;

        const tdBil = document.createElement('td');
        tdBil.className = 'px-4 py-2 text-center font-bold text-slate-800';
        tdBil.textContent = String(item.jumlah);

        const tdPct = document.createElement('td');
        tdPct.className = 'px-4 py-2 text-center font-bold text-blue-700';
        tdPct.textContent = `${item.peratus.toFixed(2)}%`;

        const itemMata = Number(
            item.mata ?? (item.peratus > 70 ? 3 : (item.peratus > 30 ? 2 : ((item.peratus > 0 || item.jumlah > 0) ? 1 : 0)))
        );
        const tdMata = document.createElement('td');
        tdMata.className = 'px-4 py-2 text-center font-black text-emerald-700';
        tdMata.textContent = String(itemMata);

        tr.appendChild(tdNama);
        tr.appendChild(tdBil);
        tr.appendChild(tdPct);
        tr.appendChild(tdMata);
        tbody.appendChild(tr);
    });
    table.appendChild(tbody);

    const tfoot = document.createElement('tfoot');
    tfoot.className = 'bg-emerald-50 border-t-2 border-emerald-200 font-black text-emerald-900';
    const footTr = document.createElement('tr');

    const tdFootLabel = document.createElement('td');
    tdFootLabel.className = 'px-4 py-2.5';
    tdFootLabel.textContent = 'Jumlah Mata Terkumpul (17 Pensijilan)';

    const tdFootCount = document.createElement('td');
    tdFootCount.className = 'px-4 py-2.5 text-center text-slate-700';
    tdFootCount.textContent = String(totalCertCount);

    const tdFootPct = document.createElement('td');
    tdFootPct.className = 'px-4 py-2.5 text-center text-blue-700';
    tdFootPct.textContent = `${pointsPercent.toFixed(2)}%`;

    const tdFootPoints = document.createElement('td');
    tdFootPoints.className = 'px-4 py-2.5 text-center text-emerald-700';
    tdFootPoints.textContent = `${totalPoints} Mata (${stats.score} / 3 Markah)`;

    footTr.appendChild(tdFootLabel);
    footTr.appendChild(tdFootCount);
    footTr.appendChild(tdFootPct);
    footTr.appendChild(tdFootPoints);
    tfoot.appendChild(footTr);
    table.appendChild(tfoot);

    tableWrap.appendChild(table);
    container.appendChild(tableWrap);
}

async function refreshLibatUrusCriteria(kodSekolah, currentYear = getCurrentPenataranYear()) {
    const activeYear = Number(currentYear) || getCurrentPenataranYear();
    const targetYear = activeYear - 1;
    const normalizedKod = String(kodSekolah || '').trim().toUpperCase();

    try {
        const result = await PenataranService.getLibatUrusCriteria(normalizedKod, activeYear);
        latestLibatUrusCriteria = {
            kod_sekolah: normalizedKod,
            assessmentYear: activeYear,
            targetYear: Number(result && result.targetYear) || targetYear,
            hasReport: Boolean(result && result.hasReport),
            count: Math.max(0, parseInt(result && result.count, 10) || 0),
            statusLabel: result && result.hasReport ? 'ADA' : 'TIADA',
            score: result && result.hasReport ? LIBAT_URUS_MAX_SCORE : 0
        };
    } catch {
        latestLibatUrusCriteria = {
            kod_sekolah: normalizedKod,
            assessmentYear: activeYear,
            targetYear,
            hasReport: false,
            count: 0,
            statusLabel: 'TIADA',
            score: 0
        };
    }

    renderLibatUrusSummaryUI(latestLibatUrusCriteria);
}

function renderLibatUrusSummaryUI(criteria) {
    const container = document.getElementById('container-admin-delima-libat-urus');
    if (!container) return;
    clearElement(container);

    const hasReport = Boolean(criteria && criteria.hasReport);
    const targetYear = Number(criteria && criteria.targetYear) || (getCurrentPenataranYear() - 1);
    const count = Math.max(0, parseInt(criteria && criteria.count, 10) || 0);
    const score = hasReport ? LIBAT_URUS_MAX_SCORE : 0;
    const statusLabel = hasReport ? 'ADA' : 'TIADA';

    const card = document.createElement('div');
    card.className = 'bg-slate-50 p-4 rounded-2xl flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 border border-slate-200';

    const leftCol = document.createElement('div');
    leftCol.className = 'space-y-1 min-w-0';

    const titleRow = document.createElement('div');
    titleRow.className = 'flex flex-wrap items-center gap-2';

    const titleSpan = document.createElement('span');
    titleSpan.className = 'text-sm font-bold text-slate-700 leading-snug';
    titleSpan.textContent = 'Laporan Libat Urus DELIMa';

    const autoTag = document.createElement('span');
    autoTag.className = 'px-2 py-0.5 rounded-md text-[10px] font-black uppercase tracking-wider bg-blue-100 text-blue-800 border border-blue-200';
    autoTag.textContent = 'Semakan Auto';

    titleRow.appendChild(titleSpan);
    titleRow.appendChild(autoTag);

    const descP = document.createElement('p');
    descP.className = 'text-xs text-slate-500 font-medium leading-relaxed';
    descP.textContent = hasReport
        ? `Pelaporan tahun ${targetYear} dikesan (${count} laporan dihantar • Maksimum ${LIBAT_URUS_MAX_SCORE} markah diberi).`
        : `Tiada pelaporan bertarikh laksana tahun ${targetYear} dikesan untuk sekolah ini (0 markah).`;

    leftCol.appendChild(titleRow);
    leftCol.appendChild(descP);

    const rightCol = document.createElement('div');
    rightCol.className = 'flex items-center gap-2 shrink-0 w-full sm:w-auto justify-end';

    const scoreBadge = document.createElement('span');
    scoreBadge.className = hasReport
        ? 'px-3 py-2 rounded-xl text-xs font-black bg-emerald-50 text-emerald-700 border border-emerald-200'
        : 'px-3 py-2 rounded-xl text-xs font-black bg-slate-100 text-slate-500 border border-slate-200';
    scoreBadge.textContent = `${score} / ${LIBAT_URUS_MAX_SCORE} Markah`;

    const statusPill = document.createElement('div');
    statusPill.className = hasReport
        ? 'min-h-[44px] px-5 py-2.5 flex items-center justify-center gap-2 rounded-xl border-2 border-emerald-600 bg-emerald-600 text-white font-black text-xs tracking-wider shadow-sm'
        : 'min-h-[44px] px-5 py-2.5 flex items-center justify-center gap-2 rounded-xl border-2 border-slate-700 bg-slate-700 text-white font-black text-xs tracking-wider shadow-sm';

    const statusIcon = document.createElement('i');
    statusIcon.className = hasReport ? 'fas fa-check-circle' : 'fas fa-times-circle';
    statusPill.appendChild(statusIcon);
    statusPill.appendChild(document.createTextNode(statusLabel));

    rightCol.appendChild(scoreBadge);
    rightCol.appendChild(statusPill);

    card.appendChild(leftCol);
    card.appendChild(rightCol);
    container.appendChild(card);
}

async function refreshPppdmCriteria(kodSekolah, currentYear = getCurrentPenataranYear()) {
    const activeYear = Number(currentYear) || getCurrentPenataranYear();
    const targetYear = activeYear - 1;
    const normalizedKod = String(kodSekolah || '').trim().toUpperCase();
    let isFallbackError = false;

    try {
        const result = await PenataranService.getPppdmCriteria(normalizedKod, activeYear);
        latestPppdmCriteria = {
            kod_sekolah: normalizedKod,
            assessmentYear: activeYear,
            targetYear: Number(result && result.targetYear) || targetYear,
            penyertaanCount: Math.max(0, parseInt(result && result.penyertaanCount, 10) || 0),
            negeriCount: Math.max(0, parseInt(result && result.negeriCount, 10) || 0),
            kebangsaanCount: Math.max(0, parseInt(result && result.kebangsaanCount, 10) || 0),
            penyertaanScore: Math.max(0, parseInt(result && result.penyertaanScore, 10) || 0),
            pencapaianScore: Math.max(0, parseInt(result && result.pencapaianScore, 10) || 0),
            totalAutoScore: Math.max(0, parseInt(result && result.totalAutoScore, 10) || 0),
            programs: Array.isArray(result && result.programs) ? result.programs : []
        };
    } catch {
        isFallbackError = true;
        const hasSavedSnapshot =
            latestPppdmCriteria &&
            latestPppdmCriteria.kod_sekolah === normalizedKod &&
            Number(latestPppdmCriteria.targetYear) === targetYear;
        if (!hasSavedSnapshot) {
            latestPppdmCriteria = {
                kod_sekolah: normalizedKod,
                assessmentYear: activeYear,
                targetYear,
                penyertaanCount: 0,
                negeriCount: 0,
                kebangsaanCount: 0,
                penyertaanScore: 0,
                pencapaianScore: 0,
                totalAutoScore: 0,
                programs: []
            };
        }
    }

    renderPppdmAutoSummaryUI(latestPppdmCriteria, isFallbackError);
}

function renderPppdmAutoSummaryUI(criteria, isFallbackError = false) {
    const penyertaanHost = document.getElementById('container-ppdm-penyertaan-auto');
    const pencapaianHost = document.getElementById('container-ppdm-pencapaian-auto');
    const targetYear = Number(criteria && criteria.targetYear) || (getCurrentPenataranYear() - 1);
    const penyertaanCount = Math.max(0, parseInt(criteria && criteria.penyertaanCount, 10) || 0);
    const negeriCount = Math.max(0, parseInt(criteria && criteria.negeriCount, 10) || 0);
    const kebangsaanCount = Math.max(0, parseInt(criteria && criteria.kebangsaanCount, 10) || 0);
    const penyertaanScore = calculatePppdmPenyertaanScore(penyertaanCount);
    const pencapaianScore = calculatePppdmPencapaianScore(negeriCount, kebangsaanCount);
    const programs = Array.isArray(criteria && criteria.programs) ? criteria.programs : [];

    if (penyertaanHost) {
        clearElement(penyertaanHost);

        const card = document.createElement('div');
        card.className = 'bg-slate-50 p-5 rounded-2xl border border-slate-200 space-y-3';

        const topRow = document.createElement('div');
        topRow.className = 'flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4';

        const leftCol = document.createElement('div');
        leftCol.className = 'space-y-1 min-w-0';

        const titleRow = document.createElement('div');
        titleRow.className = 'flex flex-wrap items-center gap-2';

        const hTitle = document.createElement('h5');
        hTitle.className = 'text-sm font-black text-slate-800 wrap-safe';
        hTitle.textContent = 'Penyertaan PPDM Tahun Sebelum (Bilangan Penyertaan Keseluruhan)';

        const autoTag = document.createElement('span');
        autoTag.className = 'px-2 py-0.5 rounded-md text-[10px] font-black uppercase tracking-wider bg-blue-100 text-blue-800 border border-blue-200';
        autoTag.textContent = 'Semakan Auto';

        titleRow.appendChild(hTitle);
        titleRow.appendChild(autoTag);

        const descP = document.createElement('p');
        descP.className = 'text-xs text-slate-500 font-medium leading-relaxed wrap-safe';
        descP.textContent = penyertaanCount > 0
            ? `Data ditarik automatik daripada modul PPDM bagi tahun ${targetYear} (${penyertaanCount} penyertaan unik • Julat: 1–5 = 1 markah, >5 = 3 markah).`
            : `Tiada rekod penyertaan modul PPDM bagi tahun ${targetYear} dikesan untuk sekolah ini (0 markah).`;

        leftCol.appendChild(titleRow);
        leftCol.appendChild(descP);

        const rightCol = document.createElement('div');
        rightCol.className = 'flex flex-wrap items-center gap-2 shrink-0 w-full sm:w-auto justify-end';

        const scoreBadge = document.createElement('span');
        scoreBadge.className = penyertaanScore > 0
            ? 'px-3 py-2 rounded-xl text-xs font-black bg-emerald-50 text-emerald-700 border border-emerald-200'
            : 'px-3 py-2 rounded-xl text-xs font-black bg-slate-100 text-slate-500 border border-slate-200';
        scoreBadge.textContent = `${penyertaanScore} / ${PPPDM_PENYERTAAN_MAX_SCORE} Markah`;

        const countPill = document.createElement('div');
        countPill.className = penyertaanCount > 0
            ? 'min-h-[44px] px-5 py-2.5 flex items-center justify-center gap-2 rounded-xl border-2 border-emerald-600 bg-emerald-600 text-white font-black text-xs tracking-wider shadow-sm'
            : 'min-h-[44px] px-5 py-2.5 flex items-center justify-center gap-2 rounded-xl border-2 border-slate-700 bg-slate-700 text-white font-black text-xs tracking-wider shadow-sm';
        countPill.textContent = `${penyertaanCount} Penyertaan`;

        rightCol.appendChild(scoreBadge);
        rightCol.appendChild(countPill);

        topRow.appendChild(leftCol);
        topRow.appendChild(rightCol);
        card.appendChild(topRow);

        if (isFallbackError) {
            const warnP = document.createElement('p');
            warnP.className = 'text-[11px] font-bold text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2';
            warnP.textContent = 'Gagal menyegerak data terkini modul PPPDM. Paparan menggunakan rekod sandaran semasa jika tersedia.';
            card.appendChild(warnP);
        }

        if (programs.length > 0) {
            const listWrap = document.createElement('div');
            listWrap.className = 'pt-3 border-t border-slate-200 space-y-2';

            const listLabel = document.createElement('p');
            listLabel.className = 'text-[10px] font-black text-slate-500 uppercase tracking-wider';
            listLabel.textContent = `Senarai Program PPDM Tahun ${targetYear} (Semakan Sekolah)`;
            listWrap.appendChild(listLabel);

            const tableWrap = document.createElement('div');
            tableWrap.className = 'overflow-x-auto max-h-56 overflow-y-auto rounded-xl border border-slate-200 bg-white';

            const table = document.createElement('table');
            table.className = 'w-full text-xs text-left';

            const thead = document.createElement('thead');
            thead.className = 'bg-slate-100 text-[10px] font-black uppercase text-slate-500 border-b border-slate-200 sticky top-0';
            const headTr = document.createElement('tr');
            ['Nama Program', 'Peringkat / Pencapaian'].forEach((heading, idx) => {
                const th = document.createElement('th');
                th.className = idx === 0 ? 'px-3 py-2' : 'px-3 py-2 text-center';
                th.textContent = heading;
                headTr.appendChild(th);
            });
            thead.appendChild(headTr);
            table.appendChild(thead);

            const tbody = document.createElement('tbody');
            tbody.className = 'divide-y divide-slate-100';
            const tbodyFrag = document.createDocumentFragment();
            programs.forEach((prog) => {
                const tr = document.createElement('tr');

                const tdNama = document.createElement('td');
                tdNama.className = 'px-3 py-2 font-semibold text-slate-700 wrap-safe';
                tdNama.textContent = prog.nama_program || '-';

                const tdStatus = document.createElement('td');
                tdStatus.className = 'px-3 py-2 text-center';
                const badge = document.createElement('span');
                const lvl = String(prog.peringkat || 'PENYERTAAN').toUpperCase();
                const award = String(prog.pencapaian || '').toUpperCase();
                if (lvl === 'KEBANGSAAN') {
                    badge.className = 'inline-block px-2 py-0.5 rounded-md text-[10px] font-black bg-purple-100 text-purple-700 border border-purple-200 wrap-safe';
                    badge.textContent = award ? `KEBANGSAAN • ${award}` : 'KEBANGSAAN';
                } else if (lvl === 'NEGERI') {
                    badge.className = 'inline-block px-2 py-0.5 rounded-md text-[10px] font-black bg-blue-100 text-blue-700 border border-blue-200 wrap-safe';
                    badge.textContent = award ? `NEGERI • ${award}` : 'NEGERI';
                } else {
                    badge.className = 'inline-block px-2 py-0.5 rounded-md text-[10px] font-bold bg-slate-100 text-slate-600 border border-slate-200';
                    badge.textContent = 'PENYERTAAN';
                }
                tdStatus.appendChild(badge);

                tr.appendChild(tdNama);
                tr.appendChild(tdStatus);
                tbodyFrag.appendChild(tr);
            });
            tbody.appendChild(tbodyFrag);
            table.appendChild(tbody);
            tableWrap.appendChild(table);
            listWrap.appendChild(tableWrap);
            card.appendChild(listWrap);
        }

        penyertaanHost.appendChild(card);
    }

    if (pencapaianHost) {
        clearElement(pencapaianHost);

        const card = document.createElement('div');
        card.className = 'bg-slate-50 p-5 rounded-2xl border border-slate-200 space-y-4';

        const topRow = document.createElement('div');
        topRow.className = 'flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3';

        const leftCol = document.createElement('div');
        leftCol.className = 'space-y-1 min-w-0';

        const titleRow = document.createElement('div');
        titleRow.className = 'flex flex-wrap items-center gap-2';

        const hTitle = document.createElement('h5');
        hTitle.className = 'text-sm font-black text-slate-800 wrap-safe';
        hTitle.textContent = 'Pencapaian PPDM Tahun Sebelum';

        const autoTag = document.createElement('span');
        autoTag.className = 'px-2 py-0.5 rounded-md text-[10px] font-black uppercase tracking-wider bg-blue-100 text-blue-800 border border-blue-200';
        autoTag.textContent = 'Semakan Auto';

        titleRow.appendChild(hTitle);
        titleRow.appendChild(autoTag);

        const descP = document.createElement('p');
        descP.className = 'text-xs text-slate-500 font-medium leading-relaxed wrap-safe';
        descP.textContent = kebangsaanCount > 0
            ? `Pencapaian tertinggi tahun ${targetYear}: Peringkat Kebangsaan (Tiada = 0, Negeri = 1 markah, Kebangsaan = 3 markah).`
            : negeriCount > 0
                ? `Pencapaian tertinggi tahun ${targetYear}: Peringkat Negeri (Tiada = 0, Negeri = 1 markah, Kebangsaan = 3 markah).`
                : `Tiada pencapaian peringkat Negeri atau Kebangsaan dikesan dalam modul PPDM bagi tahun ${targetYear} (0 markah).`;

        leftCol.appendChild(titleRow);
        leftCol.appendChild(descP);

        const scoreBadge = document.createElement('span');
        scoreBadge.className = pencapaianScore > 0
            ? 'px-3 py-2 rounded-xl text-xs font-black bg-emerald-50 text-emerald-700 border border-emerald-200 shrink-0'
            : 'px-3 py-2 rounded-xl text-xs font-black bg-slate-100 text-slate-500 border border-slate-200 shrink-0';
        scoreBadge.textContent = `${pencapaianScore} / ${PPPDM_PENCAPAIAN_MAX_SCORE} Markah`;

        topRow.appendChild(leftCol);
        topRow.appendChild(scoreBadge);
        card.appendChild(topRow);

        const gridStats = document.createElement('div');
        gridStats.className = 'grid grid-cols-1 sm:grid-cols-2 gap-3';

        [
            {
                label: 'Bilangan Peringkat Negeri',
                value: negeriCount,
                boxCls: 'bg-white p-4 rounded-xl border border-blue-200 flex items-center justify-between gap-3',
                valCls: 'text-2xl font-black text-blue-700'
            },
            {
                label: 'Bilangan Peringkat Kebangsaan',
                value: kebangsaanCount,
                boxCls: 'bg-white p-4 rounded-xl border border-purple-200 flex items-center justify-between gap-3',
                valCls: 'text-2xl font-black text-purple-700'
            }
        ].forEach((stat) => {
            const box = document.createElement('div');
            box.className = stat.boxCls;

            const lblSpan = document.createElement('span');
            lblSpan.className = 'text-xs font-bold text-slate-600 wrap-safe';
            lblSpan.textContent = stat.label;

            const valSpan = document.createElement('span');
            valSpan.className = stat.valCls;
            valSpan.textContent = String(stat.value);

            box.appendChild(lblSpan);
            box.appendChild(valSpan);
            gridStats.appendChild(box);
        });

        card.appendChild(gridStats);
        pencapaianHost.appendChild(card);
    }
}

function hydrateSavedAnswers(jawapan) {
    if (!jawapan || typeof jawapan !== 'object') return;

    PENYELARAS_ICT_ITEMS.forEach((item) => setRadioValue(item.key, jawapan[item.key]));
    ADMIN_DELIMA_ITEMS.forEach((item) => setRadioValue(item.key, jawapan[item.key]));

    const numberFields = [
        'bukan_ppdm_negeri',
        'bukan_ppdm_kebangsaan',
        'bukan_ppdm_antarabangsa'
    ];
    numberFields.forEach((id) => {
        const el = document.getElementById(id);
        if (el && jawapan[id] !== undefined && jawapan[id] !== null) {
            el.value = String(jawapan[id]);
        }
    });

    if (jawapan.bukan_ppdm_status) {
        setRadioValue('bukan_ppdm_status', jawapan.bukan_ppdm_status);
        toggleBukanPpdmFields(jawapan.bukan_ppdm_status === 'ADA');
    }

    setRadioValue('dcs_tahun_sebelum', jawapan.dcs_tahun_sebelum);
    setRadioValue('laman_rasmi_sekolah', jawapan.laman_rasmi_sekolah);
    setRadioValue('inovasi_digital_pendidikan', jawapan.inovasi_digital_pendidikan);
    setRadioValue('anugerah_bstp_sstp', jawapan.anugerah_bstp_sstp);
}

function resolveHighestTierScore(negeriCount, kebangsaanCount, antarabangsaCount) {
    if ((antarabangsaCount || 0) > 0) return 3;
    if ((kebangsaanCount || 0) > 0) return 2;
    if ((negeriCount || 0) > 0) return 1;
    return 0;
}

window.calculateScore = function(isSilentInit = false) {
    const answers = {};
    let answeredCount = 0;
    let manualAnsweredCount = 0;
    const totalCriteria = 19;

    let skorPenyelarasIct = 0;
    PENYELARAS_ICT_ITEMS.forEach((item) => {
        const val = getRadioValue(item.key);
        if (val) {
            answers[item.key] = val;
            answeredCount += 1;
            manualAnsweredCount += 1;
            if (val === 'ADA') skorPenyelarasIct += 3;
        }
    });

    const skorLibatUrus = latestLibatUrusCriteria && latestLibatUrusCriteria.hasReport
        ? LIBAT_URUS_MAX_SCORE
        : 0;
    answers.libat_urus_delima = skorLibatUrus > 0 ? 'ADA' : 'TIADA';
    answeredCount += 1;

    let skorAdminDelima = skorLibatUrus;
    ADMIN_DELIMA_ITEMS.forEach((item) => {
        const val = getRadioValue(item.key);
        if (val) {
            answers[item.key] = val;
            answeredCount += 1;
            manualAnsweredCount += 1;
            if (val === 'ADA') skorAdminDelima += 3;
        }
    });

    const ppdmPenyertaanCount = Math.max(0, parseInt(latestPppdmCriteria && latestPppdmCriteria.penyertaanCount, 10) || 0);
    const ppdmNeg = Math.max(0, parseInt(latestPppdmCriteria && latestPppdmCriteria.negeriCount, 10) || 0);
    const ppdmKeb = Math.max(0, parseInt(latestPppdmCriteria && latestPppdmCriteria.kebangsaanCount, 10) || 0);
    const skorPenyertaanPpdm = calculatePppdmPenyertaanScore(ppdmPenyertaanCount);
    const skorPencapaianPpdm = calculatePppdmPencapaianScore(ppdmNeg, ppdmKeb);

    answers.ppdm_bil_penyertaan = ppdmPenyertaanCount;
    answers.ppdm_pencapaian_negeri = ppdmNeg;
    answers.ppdm_pencapaian_kebangsaan = ppdmKeb;
    answeredCount += 2;

    const bukanPpdmStatus = getRadioValue('bukan_ppdm_status');
    let skorBukanPpdm = 0;
    if (bukanPpdmStatus) {
        answers.bukan_ppdm_status = bukanPpdmStatus;
        answeredCount += 1;
        manualAnsweredCount += 1;
        if (bukanPpdmStatus === 'ADA') {
            const bukanNeg = getIntInputValue('bukan_ppdm_negeri');
            const bukanKeb = getIntInputValue('bukan_ppdm_kebangsaan');
            const bukanAnt = getIntInputValue('bukan_ppdm_antarabangsa');
            if (bukanNeg !== null) answers.bukan_ppdm_negeri = bukanNeg;
            if (bukanKeb !== null) answers.bukan_ppdm_kebangsaan = bukanKeb;
            if (bukanAnt !== null) answers.bukan_ppdm_antarabangsa = bukanAnt;
            skorBukanPpdm = resolveHighestTierScore(bukanNeg, bukanKeb, bukanAnt);
        }
    }

    const dcsChoice = getRadioValue('dcs_tahun_sebelum');
    let skorDcs = 0;
    if (dcsChoice) {
        answers.dcs_tahun_sebelum = dcsChoice;
        answeredCount += 1;
        manualAnsweredCount += 1;
        const foundDcs = DCS_OPTIONS.find((o) => o.value === dcsChoice);
        skorDcs = foundDcs ? foundDcs.score : 0;
    }

    const skorPensijilanGuru = latestGuruCertStats && !latestGuruCertStats.blocked
        ? Number(latestGuruCertStats.score) || 0
        : 0;
    if (latestGuruCertStats && !latestGuruCertStats.blocked) {
        answeredCount += 1;
    }

    const skorPpdm = skorPenyertaanPpdm + skorPencapaianPpdm + skorBukanPpdm;
    const skorPensijilan = skorPensijilanGuru;

    const lamanChoice = getRadioValue('laman_rasmi_sekolah');
    let skorLaman = 0;
    if (lamanChoice) {
        answers.laman_rasmi_sekolah = lamanChoice;
        answeredCount += 1;
        manualAnsweredCount += 1;
        const foundLaman = LAMAN_RASMI_OPTIONS.find((o) => o.value === lamanChoice);
        skorLaman = foundLaman ? foundLaman.score : 0;
    }

    const inovasiChoice = getRadioValue('inovasi_digital_pendidikan');
    let skorInovasi = 0;
    if (inovasiChoice) {
        answers.inovasi_digital_pendidikan = inovasiChoice;
        answeredCount += 1;
        manualAnsweredCount += 1;
        const foundInovasi = INOVASI_DIGITAL_OPTIONS.find((o) => o.value === inovasiChoice);
        skorInovasi = foundInovasi ? foundInovasi.score : 0;
    }

    const anugerahChoice = getRadioValue('anugerah_bstp_sstp');
    let skorAnugerah = 0;
    if (anugerahChoice) {
        answers.anugerah_bstp_sstp = anugerahChoice;
        answeredCount += 1;
        manualAnsweredCount += 1;
        if (anugerahChoice === 'ADA') skorAnugerah = 3;
    }

    const skorKeistimewaan = skorLaman + skorInovasi + skorAnugerah;

    const total = skorPenyelarasIct + skorAdminDelima + skorPpdm + skorDcs + skorPensijilan + skorKeistimewaan;
    const percent = (total / COMPONENT_MAX_SCORES.total) * 100;
    
    const displayPercentEl = document.getElementById('displayPercent');
    if (displayPercentEl) displayPercentEl.textContent = `${percent.toFixed(1)}%`;
    
    let ratingText = '';
    let starCount = 0;
    if (answeredCount > 0) {
        if (percent >= 90) starCount = 5;
        else if (percent >= 80) starCount = 4;
        else if (percent >= 60) starCount = 3;
        else if (percent >= 40) starCount = 2;
        else starCount = 1;
    }
    
    if (starCount === 5) ratingText = '5 Bintang (Cemerlang)';
    else if (starCount === 4) ratingText = '4 Bintang (Baik)';
    else if (starCount === 3) ratingText = '3 Bintang (Harapan)';
    else if (starCount === 2) ratingText = '2 Bintang (Sederhana)';
    else if (starCount === 1) ratingText = '1 Bintang (Lemah)';
    else ratingText = 'Belum Dinilai';

    const displayRatingEl = document.getElementById('displayRating');
    if (displayRatingEl) {
        clearElement(displayRatingEl);
        const starFrag = document.createDocumentFragment();
        for (let i = 0; i < 5; i += 1) {
            const icon = document.createElement('i');
            icon.className = i < starCount
                ? 'fas fa-star drop-shadow-sm text-amber-400'
                : 'far fa-star opacity-40 text-amber-400';
            starFrag.appendChild(icon);
        }
        const labelDiv = document.createElement('div');
        labelDiv.className = 'text-xs text-amber-200 mt-2 font-black uppercase tracking-widest drop-shadow-sm';
        labelDiv.textContent = ratingText;
        starFrag.appendChild(labelDiv);
        displayRatingEl.appendChild(starFrag);
    }

    const dimensionScores = {
        penyelaras_ict: skorPenyelarasIct,
        admin_delima: skorAdminDelima,
        ppdm: skorPpdm,
        dcs: skorDcs,
        pensijilan: skorPensijilan,
        keistimewaan: skorKeistimewaan
    };

    const calcResult = {
        total,
        maxScore: COMPONENT_MAX_SCORES.total,
        percent,
        ratingText,
        dimensionScores,
        answers,
        answeredCount,
        manualAnsweredCount,
        totalCriteria
    };

    if (!isSilentInit) {
        clearTimeout(autoSaveTimeout);
        autoSaveTimeout = setTimeout(() => {
            triggerAutoSave(calcResult);
        }, 1500);
    }

    return calcResult;
}

async function triggerAutoSave(calcResult) {
    const kodSekolah = document.getElementById('kodSekolah').value;
    const namaSekolah = document.getElementById('namaSekolah').value;
    if (!kodSekolah) return;
    const activeYear = getCurrentPenataranYear();

    showAutoSaveIndicator(true);

    const bilGuru = parseInt(document.getElementById('bilGuru').value) || 0;
    const bilMurid = parseInt(document.getElementById('bilMurid').value) || 0;

    const skorJSON = {
        versi: PENATARAN_SCHEMA_VERSION,
        komponen: {
            penyelaras_ict: {
                skor: calcResult.dimensionScores.penyelaras_ict,
                maksimum: COMPONENT_MAX_SCORES.penyelaras_ict
            },
            admin_delima: {
                skor: calcResult.dimensionScores.admin_delima,
                maksimum: COMPONENT_MAX_SCORES.admin_delima
            },
            ppdm: {
                skor: calcResult.dimensionScores.ppdm,
                maksimum: COMPONENT_MAX_SCORES.ppdm
            },
            dcs: {
                skor: calcResult.dimensionScores.dcs,
                maksimum: COMPONENT_MAX_SCORES.dcs
            },
            pensijilan: {
                skor: calcResult.dimensionScores.pensijilan,
                maksimum: COMPONENT_MAX_SCORES.pensijilan
            },
            keistimewaan: {
                skor: calcResult.dimensionScores.keistimewaan,
                maksimum: COMPONENT_MAX_SCORES.keistimewaan
            }
        },
        jawapan: calcResult.answers,
        pensijilan_guru: latestGuruCertStats,
        libat_urus_delima: latestLibatUrusCriteria,
        pppdm_auto: latestPppdmCriteria,
        skor_maksimum: COMPONENT_MAX_SCORES.total
    };

    const payload = {
        kod_sekolah: kodSekolah,
        nama_sekolah: namaSekolah,
        tahun: activeYear,
        bil_guru: bilGuru,
        bil_murid: bilMurid,
        jumlah_skor: calcResult.total,
        peratus: calcResult.percent.toFixed(2) + "%",
        penarafan: calcResult.ratingText,
        skor_dimensi: skorJSON
    };

    try {
        await PenataranService.submitReport(payload);
        hasCurrentYearRecord = true;
        const slu = document.getElementById('statusLastUpdate');
        const sb = document.getElementById('statusBar');
        if (sb) sb.classList.remove('hidden');
        if (slu) slu.textContent = new Date().toLocaleString('ms-MY');
        showAutoSaveIndicator(false, true);
    } catch (err) {
        showAutoSaveIndicator(false, false);
    }
}

function showAutoSaveIndicator(isSaving, isSuccess = true) {
    let indicator = document.getElementById('autoSaveToast');
    if (!indicator) {
        indicator = document.createElement('div');
        indicator.id = 'autoSaveToast';
        indicator.className = 'fixed top-4 right-4 text-[10px] font-bold px-4 py-2 rounded-full shadow-lg z-50 transition-all duration-300 flex items-center gap-2 pointer-events-none transform -translate-y-10 opacity-0';
        document.body.appendChild(indicator);
    }
    
    clearElement(indicator);
    const icon = document.createElement('i');
    const textSpan = document.createElement('span');

    if (isSaving) {
        indicator.className = 'fixed top-4 right-4 text-[10px] font-bold px-4 py-2 rounded-full shadow-lg z-50 transition-all duration-300 flex items-center gap-2 pointer-events-none transform translate-y-0 bg-blue-600 text-white opacity-100';
        icon.className = 'fas fa-circle-notch fa-spin';
        textSpan.textContent = 'Menyimpan Auto...';
        indicator.appendChild(icon);
        indicator.appendChild(textSpan);
    } else {
        if (isSuccess) {
            indicator.className = 'fixed top-4 right-4 text-[10px] font-bold px-4 py-2 rounded-full shadow-lg z-50 transition-all duration-300 flex items-center gap-2 pointer-events-none transform translate-y-0 bg-emerald-500 text-white opacity-100';
            icon.className = 'fas fa-check-circle';
            textSpan.textContent = 'Tersimpan';
        } else {
            indicator.className = 'fixed top-4 right-4 text-[10px] font-bold px-4 py-2 rounded-full shadow-lg z-50 transition-all duration-300 flex items-center gap-2 pointer-events-none transform translate-y-0 bg-red-500 text-white opacity-100';
            icon.className = 'fas fa-exclamation-triangle';
            textSpan.textContent = 'Gagal Menyimpan';
        }
        indicator.appendChild(icon);
        indicator.appendChild(textSpan);
        setTimeout(() => {
            indicator.classList.replace('translate-y-0', '-translate-y-10');
            indicator.classList.replace('opacity-100', 'opacity-0');
        }, 2000);
    }
}

window.switchTab = function(tabId, navElement) {
    document.querySelectorAll('.tab-content').forEach(tab => tab.classList.add('hidden-section'));
    const targetTab = document.getElementById(tabId);
    if (targetTab) targetTab.classList.remove('hidden-section');
    
    document.querySelectorAll('.nav-item').forEach(item => item.classList.remove('active'));
    if (navElement) navElement.classList.add('active');
    
    window.scrollTo({ top: 0, behavior: 'smooth' });
    
    if(window.innerWidth < 768) { 
        document.getElementById('sidebar').classList.add('-translate-x-full'); 
        document.getElementById('sidebarOverlay').classList.add('hidden');
    }
    
    clearTimeout(autoSaveTimeout);
    const currentCalc = calculateScore(true);
    if (currentCalc.manualAnsweredCount > 0 || hasCurrentYearRecord) {
        triggerAutoSave(currentCalc);
    }
}

function buildReviewRows(answers) {
    const rows = [];

    PENYELARAS_ICT_ITEMS.forEach((item) => {
        rows.push({
            title: `Penyelaras ICT — ${item.label}`,
            status: answers[item.key] || 'BELUM DIISI'
        });
    });

    ADMIN_DELIMA_ITEMS.forEach((item) => {
        rows.push({
            title: `Admin DELIMa — ${item.label}`,
            status: answers[item.key] || 'BELUM DIISI'
        });
    });

    const luStatus = latestLibatUrusCriteria.statusLabel || 'TIADA';
    const luTargetYear = latestLibatUrusCriteria.targetYear || (getCurrentPenataranYear() - 1);
    const luCount = Number(latestLibatUrusCriteria.count) || 0;
    rows.push({
        title: `Admin DELIMa — Laporan Libat Urus DELIMa (Tahun ${luTargetYear})`,
        status: `${luStatus} (${luCount} laporan | Markah ${latestLibatUrusCriteria.score}/${LIBAT_URUS_MAX_SCORE})`
    });

    const ppdmTargetYear = Number(latestPppdmCriteria && latestPppdmCriteria.targetYear) || (getCurrentPenataranYear() - 1);
    const ppdmCount = Math.max(0, parseInt(latestPppdmCriteria && latestPppdmCriteria.penyertaanCount, 10) || 0);
    const ppdmNeg = Math.max(0, parseInt(latestPppdmCriteria && latestPppdmCriteria.negeriCount, 10) || 0);
    const ppdmKeb = Math.max(0, parseInt(latestPppdmCriteria && latestPppdmCriteria.kebangsaanCount, 10) || 0);
    const ppdmPenyertaanSkor = calculatePppdmPenyertaanScore(ppdmCount);
    const ppdmPencapaianSkor = calculatePppdmPencapaianScore(ppdmNeg, ppdmKeb);

    rows.push({
        title: `PPDM — Penyertaan PPDM Tahun Sebelum (${ppdmTargetYear})`,
        status: `${ppdmCount} penyertaan (Auto | Markah ${ppdmPenyertaanSkor}/${PPPDM_PENYERTAAN_MAX_SCORE})`
    });

    rows.push({
        title: `PPDM — Pencapaian PPDM Tahun Sebelum (${ppdmTargetYear}) (Negeri / Kebangsaan)`,
        status: `Negeri: ${ppdmNeg} | Kebangsaan: ${ppdmKeb} (Auto | Markah ${ppdmPencapaianSkor}/${PPPDM_PENCAPAIAN_MAX_SCORE})`
    });

    const bukanStatus = answers.bukan_ppdm_status || 'BELUM DIISI';
    const bukanDetail = bukanStatus === 'ADA'
        ? `ADA (Negeri: ${answers.bukan_ppdm_negeri ?? 0} | Kebangsaan: ${answers.bukan_ppdm_kebangsaan ?? 0} | Antarabangsa: ${answers.bukan_ppdm_antarabangsa ?? 0})`
        : bukanStatus;
    rows.push({
        title: 'PPDM — Penyertaan BUKAN PPDM Tahun Sebelum',
        status: bukanDetail
    });

    const dcsOpt = DCS_OPTIONS.find((o) => o.value === answers.dcs_tahun_sebelum);
    rows.push({
        title: 'DCS — Pencapaian Tahun Sebelum Digital Competency Score (DCS)',
        status: dcsOpt ? dcsOpt.label : 'BELUM DIISI'
    });

    const evalTotalPoints = Number(latestGuruCertStats.totalPoints ?? 0);
    rows.push({
        title: `Program Pensijilan — Pensijilan Guru Tahun Sebelum (${latestGuruCertStats.targetYear})`,
        status: latestGuruCertStats.blocked
            ? 'BILANGAN GURU = 0 (PERLU KEMASKINI)'
            : `${evalTotalPoints} Mata (${latestGuruCertStats.bilGuru} guru | Markah ${latestGuruCertStats.score}/3)`
    });

    const lamanOpt = LAMAN_RASMI_OPTIONS.find((o) => o.value === answers.laman_rasmi_sekolah);
    rows.push({
        title: 'Keistimewaan Sekolah — Pembinaan Laman Rasmi Sekolah',
        status: lamanOpt ? lamanOpt.label : 'BELUM DIISI'
    });

    const inovasiOpt = INOVASI_DIGITAL_OPTIONS.find((o) => o.value === answers.inovasi_digital_pendidikan);
    rows.push({
        title: 'Keistimewaan Sekolah — Penyertaan Pertandingan Inovasi Digital Pendidikan',
        status: inovasiOpt ? inovasiOpt.label : 'BELUM DIISI'
    });

    rows.push({
        title: 'Keistimewaan Sekolah — Pencapaian & Anugerah Pendigitalan Sekolah (BSTP / SSTP)',
        status: answers.anugerah_bstp_sstp || 'BELUM DIISI'
    });

    return rows;
}

window.updateAnalysisView = function() {
    const result = calculateScore(true);
    const tbody = document.getElementById('analysisTableBody');
    if (!tbody) return;
    clearElement(tbody);

    const reviewRows = buildReviewRows(result.answers);
    const frag = document.createDocumentFragment();
    reviewRows.forEach((row) => {
        const tr = document.createElement('tr');
        tr.className = 'bg-white border-b border-slate-100 hover:bg-slate-50 transition';

        const tdTitle = document.createElement('td');
        tdTitle.className = 'px-6 py-4 font-bold text-slate-700 leading-snug border-r border-slate-100';
        tdTitle.textContent = row.title;

        const tdStatus = document.createElement('td');
        tdStatus.className = 'px-6 py-4 text-center';
        const badge = document.createElement('span');
        const isUnfilled = row.status === 'BELUM DIISI' || row.status.includes('PERLU KEMASKINI');
        badge.className = isUnfilled
            ? 'bg-amber-100 text-amber-800 border border-amber-200 px-3 py-1 rounded-md text-[10px] font-black uppercase tracking-wider inline-block wrap-safe'
            : 'bg-blue-50 text-blue-800 border border-blue-200 px-3 py-1 rounded-md text-[10px] font-black uppercase tracking-wider inline-block wrap-safe';
        badge.textContent = row.status;
        tdStatus.appendChild(badge);

        tr.appendChild(tdTitle);
        tr.appendChild(tdStatus);
        frag.appendChild(tr);
    });
    tbody.appendChild(frag);
    
    updateRadarChart(result.dimensionScores);
}

function updateRadarChart(scores) {
    const ctx = document.getElementById('radarChart').getContext('2d');
    const dataValues = [
        (scores.penyelaras_ict / COMPONENT_MAX_SCORES.penyelaras_ict) * 100,
        (scores.admin_delima / COMPONENT_MAX_SCORES.admin_delima) * 100,
        (scores.ppdm / COMPONENT_MAX_SCORES.ppdm) * 100,
        (scores.dcs / COMPONENT_MAX_SCORES.dcs) * 100,
        (scores.pensijilan / COMPONENT_MAX_SCORES.pensijilan) * 100,
        (scores.keistimewaan / COMPONENT_MAX_SCORES.keistimewaan) * 100
    ];
    
    if (radarChartInstance) radarChartInstance.destroy();
    
    radarChartInstance = new Chart(ctx, {
        type: 'radar',
        data: { 
            labels: ['Penyelaras ICT', 'Admin DELIMa', 'PPDM', 'DCS', 'Program Pensijilan', 'Keistimewaan Sekolah'], 
            datasets: [{ 
                label: 'Pencapaian (%)', 
                data: dataValues, 
                fill: true, 
                backgroundColor: 'rgba(59, 130, 246, 0.2)', 
                borderColor: 'rgb(59, 130, 246)', 
                pointBackgroundColor: 'rgb(59, 130, 246)',
                pointBorderColor: '#fff',
                pointHoverBackgroundColor: '#fff',
                pointHoverBorderColor: 'rgb(59, 130, 246)'
            }] 
        },
        options: { 
            responsive: true,
            maintainAspectRatio: false,
            scales: { 
                r: { 
                    angleLines: { color: 'rgba(0,0,0,0.1)' }, 
                    grid: { color: 'rgba(0,0,0,0.1)' },
                    pointLabels: { font: { family: 'Inter', size: 10, weight: 'bold' }, color: '#475569' },
                    suggestedMin: 0, suggestedMax: 100, ticks: { stepSize: 20, display: false } 
                } 
            }, 
            plugins: { legend: {display: false}, tooltip: { callbacks: { label: function(c) { return ' ' + Math.round(c.raw) + '%'; } } } } 
        }
    });
}

window.generatePDF = function() {
    const activeYear = getCurrentPenataranYear();
    setTextById('pdf-namaSekolah', document.getElementById('namaSekolah').value || "-");
    setTextById('pdf-kodSekolah', document.getElementById('kodSekolah').value || "-");
    setTextById('pdf-tarikh', new Date().toLocaleDateString('ms-MY', { day: '2-digit', month: 'long', year: 'numeric' }));
    setTextById('pdf-tahun', activeYear);
    
    const calc = calculateScore(true);
    setTextById('pdf-skor', `${calc.total} / ${calc.maxScore}`);
    setTextById('pdf-peratus', `${calc.percent.toFixed(2)}%`);
    setTextById('pdf-penarafan', calc.ratingText);
    
    document.getElementById('pdf-chart-img').src = document.getElementById('radarChart').toDataURL("image/png");
    
    const pdfTable = document.getElementById('pdf-table-body');
    if (pdfTable) {
        clearElement(pdfTable);
        const frag = document.createDocumentFragment();
        buildReviewRows(calc.answers).forEach((row) => {
            const tr = document.createElement('tr');
            const tdTitle = document.createElement('td');
            tdTitle.style.padding = '5px';
            tdTitle.textContent = row.title;

            const tdStatus = document.createElement('td');
            tdStatus.style.textAlign = 'center';
            tdStatus.style.fontWeight = 'bold';
            tdStatus.style.padding = '5px';
            tdStatus.textContent = row.status;

            tr.appendChild(tdTitle);
            tr.appendChild(tdStatus);
            frag.appendChild(tr);
        });
        pdfTable.appendChild(frag);
    }

    const element = document.getElementById('pdf-template');
    element.style.display = 'block';
    const kodSek = document.getElementById('kodSekolah').value || 'SEKOLAH';
    
    html2pdf().set({ 
        margin: 10, 
        filename: `Laporan_Penataran_Digital_${kodSek}_${activeYear}.pdf`, 
        image: { type: 'jpeg', quality: 0.98 }, 
        html2canvas: { scale: 2, useCORS: true }, 
        jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' } 
    }).from(element).save().then(() => {
        element.style.display = 'none';
        Swal.fire({ icon: 'success', title: 'Berjaya', text: 'PDF Laporan sedang dimuat turun.', timer: 1500, showConfirmButton: false });
    });
}

window.submitForm = async function() {
    const activeYear = getCurrentPenataranYear();
    const calc = calculateScore(true);
    if (calc.manualAnsweredCount === 0 && !hasCurrentYearRecord) {
        Swal.fire({
            title: 'Borang Tahun Baharu Belum Diisi',
            text: `Rekod Penataran telah ditetapkan semula bagi tahun ${activeYear}. Sila lengkapkan sekurang-kurangnya satu kriteria situasi semasa sebelum menghantar.`,
            icon: 'warning',
            confirmButtonText: 'Baik, Faham',
            confirmButtonColor: '#d97706'
        });
        return;
    }
    await triggerAutoSave(calc);

    if (calc.answeredCount < calc.totalCriteria) {
        Swal.fire({
            title: 'Selesai Lebih Awal?',
            text: `Anda baru melengkapkan ${calc.answeredCount} daripada ${calc.totalCriteria} kriteria Pengurusan Digital Sekolah. Data semasa telah disimpan oleh sistem.`,
            icon: 'info',
            confirmButtonText: 'Kembali Ke Portal',
            confirmButtonColor: '#2563eb'
        }).then(() => window.location.href = '/user.html');
        return;
    }

    Swal.fire({
        icon: 'success', 
        title: 'Penilaian Selesai', 
        text: 'Kesemua data penataran sekolah digital anda telah berjaya direkodkan sepenuhnya.',
        confirmButtonColor: '#059669',
        confirmButtonText: 'Tutup'
    }).then(() => window.location.href = '/user.html');
}

function toggleLoadingLocal(show) {
    const el = document.getElementById('loadingOverlay');
    if (el) {
        if (show) el.classList.remove('hidden');
        else el.classList.add('hidden');
    }
}