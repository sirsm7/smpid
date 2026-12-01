/**
 * PENATARAN DIGITAL SERVICE (V2.0 - AUTO-SAVE EDITION)
 * Menguruskan rekod penilaian kendiri sekolah bagi Modul Penataran Sekolah Digital.
 * Dipertingkatkan untuk menyokong operasi penyimpanan auto (Auto-Save) berterusan.
 */

import { envReady } from '../config/config.js';
import { initDatabaseClient, getDatabaseClient } from '../core/db.js';

export const PENATARAN_SCHEMA_VERSION = '2026.3-pds';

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

function calculateMedian(values) {
    if (!Array.isArray(values) || values.length === 0) {
        return 0;
    }
    const sorted = [...values].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    if (sorted.length % 2 === 0) {
        return (sorted[mid - 1] + sorted[mid]) / 2;
    }
    return sorted[mid];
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

    return {
        ...record,
        skor_dimensi: rawDimensi
    };
}

export const PenataranService = {
    /**
     * Menyimpan atau mengemaskini (Upsert) laporan penataran sekolah.
     * Digunakan secara berterusan oleh enjin Auto-Save di latar belakang.
     * @param {Object} payload - Data laporan penataran separa atau penuh (Skor, Peratus, Dimensi)
     */
    async submitReport(payload) {
        const db = await resolveDbClient();
        const normalizedPayload = normalizePenataranRecord(payload || {});
        const cleanPayload = {
            ...normalizedPayload,
            kod_sekolah: String(normalizedPayload.kod_sekolah || '').trim().toUpperCase(),
            schema_versi: PENATARAN_SCHEMA_VERSION,
            updated_at: new Date().toISOString()
        };

        const { data: existing, error: checkError } = await db
            .from('smpid_penataran_digital')
            .select('id')
            .eq('kod_sekolah', cleanPayload.kod_sekolah)
            .maybeSingle();

        if (checkError) throw checkError;

        if (existing) {
            const { error } = await db
                .from('smpid_penataran_digital')
                .update(cleanPayload)
                .eq('id', existing.id);
                
            if (error) throw error;
            return { success: true, action: 'UPDATED' };
        } else {
            const { error } = await db
                .from('smpid_penataran_digital')
                .insert([cleanPayload]);
                
            if (error) throw error;
            return { success: true, action: 'INSERTED' };
        }
    },

    async getBySchool(kodSekolah) {
        const db = await resolveDbClient();
        const normalizedKod = String(kodSekolah || '').trim().toUpperCase();
        const { data, error } = await db
            .from('smpid_penataran_digital')
            .select('*')
            .eq('kod_sekolah', normalizedKod)
            .maybeSingle();

        if (error) throw error;
        return normalizePenataranRecord(data);
    },

    async getGuruCertStatsPreviousYear(kodSekolah, bilGuru, currentYear = new Date().getFullYear()) {
        const totalGuru = Number(bilGuru) || 0;
        const targetYear = Number(currentYear) - 1;

        if (totalGuru <= 0) {
            return {
                blocked: true,
                reason: 'BIL_GURU_ZERO',
                targetYear,
                bilGuru: 0,
                breakdown: [],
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
            .eq('tahun', targetYear);

        if (error) throw error;

        const records = Array.isArray(data) ? data : [];
        const breakdown = TARGET_GURU_CERTIFICATES.map((certName) => {
            const count = records.filter((row) => {
                const normalizedTitle = String(row.nama_pertandingan || '')
                    .trim()
                    .toUpperCase()
                    .replace(/\s+/g, ' ');
                return normalizedTitle === certName;
            }).length;
            const percent = Number(((count / totalGuru) * 100).toFixed(2));
            return {
                nama: certName,
                jumlah: count,
                peratus: percent
            };
        });

        const rawMedian = calculateMedian(breakdown.map((item) => item.peratus));
        const medianPercent = Number(rawMedian.toFixed(2));

        let score = 1;
        if (medianPercent > 70) {
            score = 3;
        } else if (medianPercent >= 31) {
            score = 2;
        }

        return {
            blocked: false,
            reason: null,
            targetYear,
            bilGuru: totalGuru,
            breakdown,
            medianPercent,
            score
        };
    },

    async getAll() {
        const db = await resolveDbClient();
        const { data, error } = await db
            .from('smpid_penataran_digital')
            .select('*')
            .order('jumlah_skor', { ascending: false });

        if (error) throw error;
        return Array.isArray(data) ? data.map(normalizePenataranRecord) : [];
    },

    async deleteRecord(kodSekolah) {
        const db = await resolveDbClient();
        const normalizedKod = String(kodSekolah || '').trim().toUpperCase();
        const { error } = await db
            .from('smpid_penataran_digital')
            .delete()
            .eq('kod_sekolah', normalizedKod);

        if (error) throw error;
        return { success: true };
    }
};