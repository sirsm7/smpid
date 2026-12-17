/**
 * PENATARAN DIGITAL SERVICE (V2.0 - AUTO-SAVE EDITION)
 * Menguruskan rekod penilaian kendiri sekolah bagi Modul Penataran Sekolah Digital.
 * Dipertingkatkan untuk menyokong operasi penyimpanan auto (Auto-Save) berterusan.
 */

import { envReady } from '../config/config.js';
import { initDatabaseClient, getDatabaseClient } from '../core/db.js';
import { libatUrusService } from './libat_urus.service.js';

export const PENATARAN_SCHEMA_VERSION = '2026.5-pds';
export const LIBAT_URUS_MAX_SCORE = 3;
export const PPPDM_PENYERTAAN_MAX_SCORE = 3;
export const PPPDM_PENCAPAIAN_MAX_SCORE = 3;
const PPPDM_AUTO_PAGE_SIZE = 1000;

export const PENATARAN_SECTIONS = Object.freeze([
    Object.freeze({
        id: 'pppdm',
        tajuk: 'PPPDM',
        subtajuk: 'Pelan Pemerkasaan Pendidikan Digital Murid'
    }),
    Object.freeze({
        id: 'dcs',
        tajuk: 'DCS',
        subtajuk: 'Digital Competency Score'
    }),
    Object.freeze({
        id: 'dcs_pensijilan',
        tajuk: 'DCS dan Pensijilan',
        subtajuk: 'PROGRAM PENSIJILAN'
    }),
    Object.freeze({
        id: 'keistimewaan_sekolah',
        tajuk: 'Keistimewaan Sekolah',
        subtajuk: 'Keistimewaan Sekolah'
    })
]);

export const TARGET_GURU_CERTIFICATES = Object.freeze([
    'GOOGLE CERTIFIED EDUCATOR LEVEL 1',
    'GOOGLE CERTIFIED EDUCATOR LEVEL 2',
    'GEMINI CERTIFIED EDUCATOR',
    'GOOGLE CERTIFIED TRAINER',
    'GOOGLE CERTIFIED COACH',
    'GOOGLE CERTIFIED INNOVATOR',
    'GOOGLE AI EDUCATOR SERIES',
    'MICROSOFT CERTIFIED EDUCATOR',
    'MICROSOFT INNOVATIVE EDUCATOR EXPERT',
    'MICROSOFT CERTIFIED TRAINER',
    'MICROSOFT LEARN FOR EDUCATORS',
    'MINECRAFT EDUCATION AMBASSADORS',
    'APPLE TEACHER',
    'APPLE TEACHER PORTFOLIO',
    'APPLE TEACHER SWIFT PLAYGROUND',
    'APPLE LEARNING COACH',
    'APPLE DISTINGUISHED EDUCATOR'
]);

async function resolveDbClient() {
    await envReady;
    const client = await initDatabaseClient();
    return client || getDatabaseClient();
}

export function getCurrentPenataranYear(referenceDate = new Date()) {
    try {
        const parts = new Intl.DateTimeFormat('en-CA', {
            timeZone: 'Asia/Kuala_Lumpur',
            year: 'numeric'
        }).formatToParts(referenceDate);
        const yearPart = parts.find((p) => p.type === 'year');
        const parsed = yearPart ? parseInt(yearPart.value, 10) : NaN;
        if (!Number.isNaN(parsed) && parsed >= 2020) {
            return parsed;
        }
    } catch {}
    return referenceDate.getFullYear();
}

function purgeStalePenataranLocalCache(activeYear = getCurrentPenataranYear()) {
    if (typeof window === 'undefined' || !window.localStorage) {
        return;
    }
    try {
        const currentYearTag = String(activeYear);
        Object.keys(window.localStorage).forEach((key) => {
            const lowerKey = key.toLowerCase();
            if (lowerKey.includes('penataran') && !key.includes(currentYearTag)) {
                const hasOtherYear = /\b20\d{2}\b/.test(key);
                if (hasOtherYear) {
                    window.localStorage.removeItem(key);
                }
            }
        });
    } catch {}
}

function calculateCertItemPoint(percent, count = 0) {
    if (percent > 70) {
        return 3;
    }
    if (percent > 30) {
        return 2;
    }
    if (percent > 0 || count > 0) {
        return 1;
    }
    return 0;
}

function calculateCertScoreFromPoints(totalPoints) {
    if (totalPoints >= 10) {
        return 3;
    }
    if (totalPoints >= 5) {
        return 2;
    }
    if (totalPoints >= 1) {
        return 1;
    }
    return 0;
}

export function calculatePppdmPenyertaanScore(count) {
    const num = Math.max(0, parseInt(count, 10) || 0);
    if (num > 5) {
        return 3;
    }
    if (num >= 1) {
        return 1;
    }
    return 0;
}

export function calculatePppdmPencapaianScore(negeriCount, kebangsaanCount) {
    if (Math.max(0, parseInt(kebangsaanCount, 10) || 0) > 0) {
        return 3;
    }
    if (Math.max(0, parseInt(negeriCount, 10) || 0) > 0) {
        return 1;
    }
    return 0;
}

function getPppdmTierRank(peringkat) {
    if (peringkat === 'KEBANGSAAN') {
        return 2;
    }
    if (peringkat === 'NEGERI') {
        return 1;
    }
    return 0;
}

function buildPppdmCriteriaEntry(kodSekolah, assessmentYear, targetYear, stats = {}) {
    const resolvedAssessmentYear = Number(assessmentYear) || getCurrentPenataranYear();
    const resolvedTargetYear = Number(targetYear) || (resolvedAssessmentYear - 1);
    const normalizedKod = String(kodSekolah || '').trim().toUpperCase();
    const penyertaanCount = Math.max(0, parseInt(stats.penyertaanCount, 10) || 0);
    const negeriCount = Math.max(0, parseInt(stats.negeriCount, 10) || 0);
    const kebangsaanCount = Math.max(0, parseInt(stats.kebangsaanCount, 10) || 0);
    const penyertaanScore = calculatePppdmPenyertaanScore(penyertaanCount);
    const pencapaianScore = calculatePppdmPencapaianScore(negeriCount, kebangsaanCount);
    const programs = Array.isArray(stats.programs) ? stats.programs : [];

    return {
        kod_sekolah: normalizedKod,
        assessmentYear: resolvedAssessmentYear,
        targetYear: resolvedTargetYear,
        penyertaanCount,
        negeriCount,
        kebangsaanCount,
        penyertaanScore,
        pencapaianScore,
        totalAutoScore: penyertaanScore + pencapaianScore,
        programs
    };
}

async function fetchAllPppdmRows(db, tableName, selectClause, filters = [], orderCol = 'id') {
    const allRows = [];
    let from = 0;

    while (true) {
        const to = from + PPPDM_AUTO_PAGE_SIZE - 1;
        let query = db.from(tableName).select(selectClause).range(from, to);

        filters.forEach((f) => {
            if (f && f.op === 'eq') {
                query = query.eq(f.col, f.val);
            }
        });

        if (orderCol) {
            query = query.order(orderCol, { ascending: true });
        }

        const { data, error } = await query;
        if (error) {
            throw error;
        }

        const batch = Array.isArray(data) ? data : [];
        allRows.push(...batch);

        if (batch.length < PPPDM_AUTO_PAGE_SIZE) {
            break;
        }
        from += PPPDM_AUTO_PAGE_SIZE;
    }

    return allRows;
}

function aggregatePppdmCriteriaRows(programRows, penyertaanRows, assessmentYear, targetYear) {
    const programMap = new Map();
    (Array.isArray(programRows) ? programRows : []).forEach((prog) => {
        const progId = Number(prog && prog.id);
        const nama = String(prog && prog.nama_program ? prog.nama_program : '')
            .trim()
            .toUpperCase();
        if (!Number.isNaN(progId) && progId > 0 && nama) {
            programMap.set(progId, nama);
        }
    });

    const buckets = {};
    const seenParticipation = new Set();

    (Array.isArray(penyertaanRows) ? penyertaanRows : []).forEach((row) => {
        if (!row || row.penyertaan !== true) {
            return;
        }
        const kod = String(row.kod_sekolah || '').trim().toUpperCase();
        const progId = Number(row.program_id);
        if (!kod || !programMap.has(progId)) {
            return;
        }

        const namaProgram = programMap.get(progId);
        if (!buckets[kod]) {
            buckets[kod] = {
                penyertaanCount: 0,
                negeriCount: 0,
                kebangsaanCount: 0,
                programEntries: new Map()
            };
        }

        const bucket = buckets[kod];
        const dedupKey = `${kod}|${targetYear}|${namaProgram}`;
        if (!seenParticipation.has(dedupKey)) {
            seenParticipation.add(dedupKey);
            bucket.penyertaanCount += 1;
        }

        const rawPeringkat = String(row.peringkat || '').trim().toUpperCase();
        const rawPencapaian = String(row.pencapaian || '').trim().toUpperCase();
        const isValidAward =
            Boolean(rawPencapaian) &&
            (rawPeringkat === 'NEGERI' || rawPeringkat === 'KEBANGSAAN');

        if (isValidAward) {
            if (rawPeringkat === 'KEBANGSAAN') {
                bucket.kebangsaanCount += 1;
            } else {
                bucket.negeriCount += 1;
            }
        }

        const candidateEntry = {
            nama_program: namaProgram,
            peringkat: isValidAward ? rawPeringkat : 'PENYERTAAN',
            pencapaian: isValidAward ? rawPencapaian : ''
        };

        const existingEntry = bucket.programEntries.get(namaProgram);
        if (
            !existingEntry ||
            getPppdmTierRank(candidateEntry.peringkat) > getPppdmTierRank(existingEntry.peringkat) ||
            (getPppdmTierRank(candidateEntry.peringkat) === getPppdmTierRank(existingEntry.peringkat) &&
                Boolean(candidateEntry.pencapaian) &&
                !existingEntry.pencapaian)
        ) {
            bucket.programEntries.set(namaProgram, candidateEntry);
        }
    });

    const bySchool = {};
    Object.entries(buckets).forEach(([kod, bucket]) => {
        const programs = Array.from(bucket.programEntries.values()).sort((a, b) => {
            const tierDiff = getPppdmTierRank(b.peringkat) - getPppdmTierRank(a.peringkat);
            if (tierDiff !== 0) {
                return tierDiff;
            }
            return a.nama_program.localeCompare(b.nama_program);
        });

        bySchool[kod] = buildPppdmCriteriaEntry(kod, assessmentYear, targetYear, {
            penyertaanCount: bucket.penyertaanCount,
            negeriCount: bucket.negeriCount,
            kebangsaanCount: bucket.kebangsaanCount,
            programs
        });
    });

    return bySchool;
}

export function normalizePenataranRecord(record) {
    if (!record || typeof record !== 'object') {
        return record;
    }
    const rawDimensi =
        record.skor_dimensi && typeof record.skor_dimensi === 'object' && !Array.isArray(record.skor_dimensi)
            ? { ...record.skor_dimensi }
            : {};

    if (
        rawDimensi.keistimewaan_sekolah === undefined &&
        rawDimensi['Keistimewaan Sekolah / Jaringan & Jalinan'] !== undefined
    ) {
        rawDimensi.keistimewaan_sekolah = rawDimensi['Keistimewaan Sekolah / Jaringan & Jalinan'];
    }

    const resolvedYear = Number(record.tahun) || getCurrentPenataranYear();
    const rawLibatUrus =
        rawDimensi.libat_urus_delima &&
        typeof rawDimensi.libat_urus_delima === 'object' &&
        !Array.isArray(rawDimensi.libat_urus_delima)
            ? rawDimensi.libat_urus_delima
            : null;

    if (rawLibatUrus) {
        const count = Math.max(0, parseInt(rawLibatUrus.count, 10) || 0);
        const hasReport = Boolean(rawLibatUrus.hasReport) || count > 0 || Number(rawLibatUrus.score) > 0;
        rawDimensi.libat_urus_delima = {
            ...rawLibatUrus,
            targetYear: Number(rawLibatUrus.targetYear) || (resolvedYear - 1),
            hasReport,
            count: hasReport ? Math.max(1, count) : 0,
            statusLabel: hasReport ? 'ADA' : 'TIADA',
            score: hasReport ? LIBAT_URUS_MAX_SCORE : 0
        };
    }

    const rawPppdmAuto =
        rawDimensi.pppdm_auto &&
        typeof rawDimensi.pppdm_auto === 'object' &&
        !Array.isArray(rawDimensi.pppdm_auto)
            ? rawDimensi.pppdm_auto
            : null;

    if (rawPppdmAuto) {
        const normalizedPrograms = Array.isArray(rawPppdmAuto.programs)
            ? rawPppdmAuto.programs
                  .filter((p) => p && typeof p === 'object' && p.nama_program)
                  .map((p) => ({
                      nama_program: String(p.nama_program).trim().toUpperCase(),
                      peringkat: ['NEGERI', 'KEBANGSAAN'].includes(
                          String(p.peringkat || '').trim().toUpperCase()
                      )
                          ? String(p.peringkat).trim().toUpperCase()
                          : 'PENYERTAAN',
                      pencapaian: String(p.pencapaian || '').trim().toUpperCase()
                  }))
            : [];

        rawDimensi.pppdm_auto = buildPppdmCriteriaEntry(
            rawPppdmAuto.kod_sekolah || record.kod_sekolah,
            rawPppdmAuto.assessmentYear || resolvedYear,
            rawPppdmAuto.targetYear || (resolvedYear - 1),
            {
                penyertaanCount: rawPppdmAuto.penyertaanCount,
                negeriCount: rawPppdmAuto.negeriCount,
                kebangsaanCount: rawPppdmAuto.kebangsaanCount,
                programs: normalizedPrograms
            }
        );
    }

    return {
        ...record,
        tahun: resolvedYear,
        skor_dimensi: rawDimensi
    };
}

export const PenataranService = {
    async submitReport(payload) {
        const db = await resolveDbClient();
        const activeYear = getCurrentPenataranYear();
        purgeStalePenataranLocalCache(activeYear);
        const normalizedPayload = normalizePenataranRecord(payload || {});
        const targetYear = Number(normalizedPayload.tahun) || activeYear;
        const cleanPayload = {
            ...normalizedPayload,
            kod_sekolah: String(normalizedPayload.kod_sekolah || '').trim().toUpperCase(),
            tahun: targetYear,
            schema_versi: PENATARAN_SCHEMA_VERSION,
            updated_at: new Date().toISOString()
        };

        const { data: existing, error: checkError } = await db
            .from('smpid_penataran_digital')
            .select('id')
            .eq('kod_sekolah', cleanPayload.kod_sekolah)
            .eq('tahun', targetYear)
            .maybeSingle();

        if (checkError) throw checkError;

        if (existing) {
            const { error } = await db
                .from('smpid_penataran_digital')
                .update(cleanPayload)
                .eq('id', existing.id);

            if (error) throw error;
            return { success: true, action: 'UPDATED', tahun: targetYear };
        } else {
            const { error } = await db
                .from('smpid_penataran_digital')
                .insert([cleanPayload]);

            if (error) throw error;
            return { success: true, action: 'INSERTED', tahun: targetYear };
        }
    },

    async getBySchool(kodSekolah, targetYear = null) {
        const db = await resolveDbClient();
        const resolvedYear = Number(targetYear) || getCurrentPenataranYear();
        purgeStalePenataranLocalCache(resolvedYear);
        const normalizedKod = String(kodSekolah || '').trim().toUpperCase();
        const { data, error } = await db
            .from('smpid_penataran_digital')
            .select('*')
            .eq('kod_sekolah', normalizedKod)
            .eq('tahun', resolvedYear)
            .maybeSingle();

        if (error) throw error;
        return normalizePenataranRecord(data);
    },

    async getGuruCertAvailableYears(kodSekolah, currentYear = getCurrentPenataranYear()) {
        const currYear = Number(currentYear) || getCurrentPenataranYear();
        const evalYear = currYear - 1;
        const yearSet = new Set([currYear, evalYear]);

        const db = await resolveDbClient();
        const normalizedKod = String(kodSekolah || '').trim().toUpperCase();
        if (normalizedKod) {
            const { data, error } = await db
                .from('smpid_pencapaian')
                .select('tahun')
                .eq('kod_sekolah', normalizedKod)
                .eq('kategori', 'GURU')
                .eq('jenis_rekod', 'PENSIJILAN');

            if (error) throw error;

            (Array.isArray(data) ? data : []).forEach((row) => {
                const parsedYear = parseInt(row.tahun, 10);
                if (!Number.isNaN(parsedYear) && parsedYear >= 2000 && parsedYear <= currYear + 1) {
                    yearSet.add(parsedYear);
                }
            });
        }

        return Array.from(yearSet).sort((a, b) => b - a);
    },

    async getGuruCertStatsByYear(kodSekolah, bilGuru, targetYear, currentYear = getCurrentPenataranYear()) {
        const totalGuru = Number(bilGuru) || 0;
        const currYear = Number(currentYear) || getCurrentPenataranYear();
        const evaluationYear = currYear - 1;
        const resolvedYear = Number(targetYear) || evaluationYear;

        if (totalGuru <= 0) {
            return {
                blocked: true,
                reason: 'BIL_GURU_ZERO',
                targetYear: resolvedYear,
                evaluationYear,
                isEvaluationYear: resolvedYear === evaluationYear,
                bilGuru: 0,
                totalCertCount: 0,
                breakdown: [],
                totalPoints: 0,
                maxPoints: TARGET_GURU_CERTIFICATES.length * 3,
                pointsPercent: 0,
                averagePercent: 0,
                medianPercent: 0,
                score: 0
            };
        }

        const db = await resolveDbClient();
        const normalizedKod = String(kodSekolah || '').trim().toUpperCase();
        const { data, error } = await db
            .from('smpid_pencapaian')
            .select('nama_pertandingan')
            .eq('kod_sekolah', normalizedKod)
            .eq('kategori', 'GURU')
            .eq('jenis_rekod', 'PENSIJILAN')
            .eq('tahun', resolvedYear);

        if (error) throw error;

        const records = Array.isArray(data) ? data : [];
        let totalCertCount = 0;
        const breakdown = TARGET_GURU_CERTIFICATES.map((certName) => {
            const count = records.filter((row) => {
                const normalizedTitle = String(row.nama_pertandingan || '')
                    .trim()
                    .toUpperCase()
                    .replace(/\s+/g, ' ');
                return normalizedTitle === certName;
            }).length;
            totalCertCount += count;
            const percent = Number(((count / totalGuru) * 100).toFixed(2));
            const mata = calculateCertItemPoint(percent, count);
            return {
                nama: certName,
                jumlah: count,
                peratus: percent,
                mata
            };
        });

        const totalPercentSum = breakdown.reduce((sum, item) => sum + item.peratus, 0);
        const rawAverage = TARGET_GURU_CERTIFICATES.length > 0
            ? totalPercentSum / TARGET_GURU_CERTIFICATES.length
            : 0;
        const averagePercent = Number(rawAverage.toFixed(2));
        const totalPoints = breakdown.reduce((sum, item) => sum + item.mata, 0);
        const maxPoints = TARGET_GURU_CERTIFICATES.length * 3;
        const pointsPercent = maxPoints > 0
            ? Number(((totalPoints / maxPoints) * 100).toFixed(2))
            : 0;
        const score = calculateCertScoreFromPoints(totalPoints);

        return {
            blocked: false,
            reason: null,
            targetYear: resolvedYear,
            evaluationYear,
            isEvaluationYear: resolvedYear === evaluationYear,
            bilGuru: totalGuru,
            totalCertCount,
            breakdown,
            totalPoints,
            maxPoints,
            pointsPercent,
            averagePercent,
            medianPercent: averagePercent,
            score
        };
    },

    async getGuruCertStatsPreviousYear(kodSekolah, bilGuru, currentYear = getCurrentPenataranYear()) {
        const currYear = Number(currentYear) || getCurrentPenataranYear();
        return this.getGuruCertStatsByYear(kodSekolah, bilGuru, currYear - 1, currYear);
    },

    async getLibatUrusCriteria(kodSekolah, currentYear = getCurrentPenataranYear()) {
        await resolveDbClient();
        const currYear = Number(currentYear) || getCurrentPenataranYear();
        return libatUrusService.evaluatePenataranCriteria(kodSekolah, currYear);
    },

    async getLibatUrusCriteriaMap(currentYear = getCurrentPenataranYear()) {
        await resolveDbClient();
        const currYear = Number(currentYear) || getCurrentPenataranYear();
        return libatUrusService.getPenataranCriteriaMap(currYear);
    },

    async getPppdmCriteria(kodSekolah, currentYear = getCurrentPenataranYear()) {
        const db = await resolveDbClient();
        if (!db) {
            throw new Error('Sambungan pangkalan data tidak tersedia.');
        }
        const assessmentYear = Number(currentYear) || getCurrentPenataranYear();
        const targetYear = assessmentYear - 1;
        const normalizedKod = String(kodSekolah || '').trim().toUpperCase();

        if (!normalizedKod) {
            return buildPppdmCriteriaEntry('', assessmentYear, targetYear);
        }

        const [programRows, penyertaanRows] = await Promise.all([
            fetchAllPppdmRows(db, 'smpid_pppdm_program', 'id, nama_program', [], 'id'),
            fetchAllPppdmRows(
                db,
                'smpid_pppdm_penyertaan',
                'id, kod_sekolah, program_id, tahun, penyertaan, peringkat, pencapaian',
                [
                    { op: 'eq', col: 'kod_sekolah', val: normalizedKod },
                    { op: 'eq', col: 'tahun', val: targetYear },
                    { op: 'eq', col: 'penyertaan', val: true }
                ],
                'id'
            )
        ]);

        const bySchool = aggregatePppdmCriteriaRows(
            programRows,
            penyertaanRows,
            assessmentYear,
            targetYear
        );
        return (
            bySchool[normalizedKod] ||
            buildPppdmCriteriaEntry(normalizedKod, assessmentYear, targetYear)
        );
    },

    async getPppdmCriteriaMap(currentYear = getCurrentPenataranYear()) {
        const db = await resolveDbClient();
        if (!db) {
            throw new Error('Sambungan pangkalan data tidak tersedia.');
        }
        const assessmentYear = Number(currentYear) || getCurrentPenataranYear();
        const targetYear = assessmentYear - 1;

        const [programRows, penyertaanRows] = await Promise.all([
            fetchAllPppdmRows(db, 'smpid_pppdm_program', 'id, nama_program', [], 'id'),
            fetchAllPppdmRows(
                db,
                'smpid_pppdm_penyertaan',
                'id, kod_sekolah, program_id, tahun, penyertaan, peringkat, pencapaian',
                [
                    { op: 'eq', col: 'tahun', val: targetYear },
                    { op: 'eq', col: 'penyertaan', val: true }
                ],
                'id'
            )
        ]);

        const bySchool = aggregatePppdmCriteriaRows(
            programRows,
            penyertaanRows,
            assessmentYear,
            targetYear
        );
        return {
            assessmentYear,
            targetYear,
            bySchool
        };
    },

    async getAvailableYears() {
        const db = await resolveDbClient();
        const activeYear = getCurrentPenataranYear();
        const yearSet = new Set([activeYear]);
        const { data, error } = await db
            .from('smpid_penataran_digital')
            .select('tahun');

        if (error) throw error;
        (Array.isArray(data) ? data : []).forEach((row) => {
            const parsed = parseInt(row.tahun, 10);
            if (!Number.isNaN(parsed) && parsed >= 2020 && parsed <= activeYear + 1) {
                yearSet.add(parsed);
            }
        });
        return Array.from(yearSet).sort((a, b) => b - a);
    },

    async getAll(targetYear = null) {
        const db = await resolveDbClient();
        const activeYear = getCurrentPenataranYear();
        purgeStalePenataranLocalCache(activeYear);
        let query = db
            .from('smpid_penataran_digital')
            .select('*');

        if (String(targetYear || '').toUpperCase() === 'ALL') {
            query = query
                .order('tahun', { ascending: false })
                .order('jumlah_skor', { ascending: false });
        } else {
            const resolvedYear = Number(targetYear) || activeYear;
            query = query
                .eq('tahun', resolvedYear)
                .order('jumlah_skor', { ascending: false });
        }

        const { data, error } = await query;

        if (error) throw error;
        return Array.isArray(data) ? data.map(normalizePenataranRecord) : [];
    },

    async deleteRecord(kodSekolah, recordId = null, targetYear = null) {
        const db = await resolveDbClient();
        const resolvedYear = Number(targetYear) || getCurrentPenataranYear();
        const isFirstObj = kodSekolah && typeof kodSekolah === 'object';
        const isSecondObj = recordId && typeof recordId === 'object';
        const rawKod = isFirstObj
            ? (kodSekolah.kod_sekolah || kodSekolah.kodSekolah || '')
            : (isSecondObj ? (recordId.kod_sekolah || recordId.kodSekolah || '') : kodSekolah);
        const rawId = isFirstObj && (kodSekolah.id || kodSekolah.record_id)
            ? (kodSekolah.id || kodSekolah.record_id)
            : (isSecondObj ? (recordId.id || recordId.record_id || null) : recordId);
        const normalizedKod = String(rawKod || '').trim().toUpperCase();
        const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
        const cleanRecordId = rawId && uuidPattern.test(String(rawId).trim())
            ? String(rawId).trim()
            : (uuidPattern.test(normalizedKod) ? normalizedKod : null);
        const cleanKod = uuidPattern.test(normalizedKod) ? '' : normalizedKod;

        if (!cleanKod && !cleanRecordId) {
            throw new Error('Kod sekolah atau ID rekod tidak sah untuk dipadam.');
        }

        let deletedCount = 0;

        const { data: rpcData, error: rpcError } = await db.rpc('nadim_padam_penataran', {
            p_kod_sekolah: cleanKod || null,
            p_record_id: cleanRecordId
        });

        if (rpcError) {
            const isMissingRpc =
                rpcError.code === 'PGRST202' ||
                rpcError.code === '42883';

            if (!isMissingRpc) {
                throw new Error(rpcError.message || 'Gagal melaksanakan fungsi pemadaman penataran.');
            }

            let deleteQuery = db.from('smpid_penataran_digital').delete();
            if (cleanRecordId && cleanKod) {
                deleteQuery = deleteQuery.or(`id.eq.${cleanRecordId},kod_sekolah.eq.${cleanKod}`);
            } else if (cleanRecordId) {
                deleteQuery = deleteQuery.eq('id', cleanRecordId);
            } else {
                deleteQuery = deleteQuery.eq('kod_sekolah', cleanKod).eq('tahun', resolvedYear);
            }

            const { data: deletedRows, error: delError } = await deleteQuery.select('id');
            if (delError) throw delError;
            deletedCount = Array.isArray(deletedRows) ? deletedRows.length : 0;
        } else if (typeof rpcData === 'number') {
            deletedCount = rpcData;
        } else if (Array.isArray(rpcData) && rpcData.length > 0) {
            const firstRow = rpcData[0];
            deletedCount = Number(firstRow && firstRow.deleted_count !== undefined ? firstRow.deleted_count : rpcData.length) || 0;
        } else if (rpcData && typeof rpcData === 'object') {
            if (rpcData.success === false) {
                throw new Error(rpcData.message || 'Pemadaman rekod ditolak oleh pelayan.');
            }
            if (rpcData.deleted_count !== undefined) {
                deletedCount = Number(rpcData.deleted_count) || 0;
            } else if (rpcData.count !== undefined) {
                deletedCount = Number(rpcData.count) || 0;
            } else if (rpcData.success === true) {
                deletedCount = 1;
            }
        } else {
            let verifyQuery = db.from('smpid_penataran_digital').select('id');
            if (cleanRecordId) {
                verifyQuery = verifyQuery.eq('id', cleanRecordId);
            } else {
                verifyQuery = verifyQuery.eq('kod_sekolah', cleanKod).eq('tahun', resolvedYear);
            }
            const { data: remainingRows, error: verifyError } = await verifyQuery;
            if (verifyError) throw verifyError;
            if (!Array.isArray(remainingRows) || remainingRows.length === 0) {
                deletedCount = 1;
            }
        }

        if (deletedCount <= 0) {
            throw new Error('Rekod sekolah tidak ditemui atau disekat polisi pangkalan data semasa proses padam/reset.');
        }

        if (cleanKod && typeof window !== 'undefined') {
            try {
                if (window.localStorage) {
                    const lsKeys = Object.keys(window.localStorage);
                    lsKeys.forEach((k) => {
                        if (k.toLowerCase().includes('penataran') && k.toUpperCase().includes(cleanKod)) {
                            window.localStorage.removeItem(k);
                        }
                    });
                }
            } catch {}
        }

        return {
            success: true,
            deletedCount,
            kod_sekolah: cleanKod
        };
    },

    async resetSchoolRecord(kodSekolah, recordId = null, targetYear = null) {
        return this.deleteRecord(kodSekolah, recordId, targetYear);
    }
};