/**
 * @file libat_urus.service.js
 * @description Service class handling Supabase and GAS integration for Libat Urus DELIMa module.
 * @module LibatUrusService
 * KEMASKINI V3.0 (SWR CACHE EDITION): 
 * Menerapkan cache IndexedDB Stale-While-Revalidate untuk tarikan data yang berat,
 * meminimumkan pertanyaan pangkalan data yang berulang.
 */

import { APP_CONFIG } from '../config/app.config.js';
import { getDatabaseClient } from '../core/db.js';
import { uploadLibatUrusFileToDrive } from '../core/helpers.js';
import { IDBCache } from '../core/idb.js';

class LibatUrusService {
    constructor() {
        this.tableName = APP_CONFIG.DB_TABLES.LIBAT_URUS;
    }

    async uploadReportFile(file) {
        if (!file) {
            return uploadLibatUrusFileToDrive(file);
        }
        const prefixedFile = new File([file], `${Date.now()}_${file.name}`, {
            type: file.type || 'application/octet-stream'
        });
        return uploadLibatUrusFileToDrive(prefixedFile);
    }

    async createLibatUrus(data) {
        const dateObj = new Date(data.tarikh_laksana);
        const monthsInMalay = [
            'JANUARI', 'FEBRUARI', 'MAC', 'APRIL', 'MEI', 'JUN',
            'JULAI', 'OGOS', 'SEPTEMBER', 'OKTOBER', 'NOVEMBER', 'DISEMBER'
        ];
        const bulan = monthsInMalay[dateObj.getMonth()];

        const payload = {
            kod_sekolah: data.kod_sekolah,
            kategori_sasar: data.kategori_sasar,
            tarikh_laksana: data.tarikh_laksana,
            bulan: bulan,
            tempat: data.tempat,
            jumlah_peserta: parseInt(data.jumlah_peserta, 10),
            pautan_fail: data.pautan_fail,
            mod_pelaksanaan: data.mod_pelaksanaan
        };

        const db = getDatabaseClient();
        if (!db) throw new Error("Sambungan pangkalan data disekat. Sila matikan pelanjutan AdBlocker atau Brave Shields anda.");

        const { data: insertedData, error } = await db
            .from(this.tableName)
            .insert([payload])
            .select();

        if (error) {
            console.error('Error inserting Libat Urus record:', error);
            throw new Error(error.message);
        }

        // Cache Invalidation (Surgical)
        await IDBCache.invalidateByPrefix('GLOBAL_lu_all'); // Buang senarai penuh untuk Admin
        await IDBCache.invalidateByPrefix(`GLOBAL_lu_school_${data.kod_sekolah}`); // Buang senarai sekolah khusus ini

        return insertedData[0];
    }

    /**
     * Mengambil laporan penuh (Admin View) menggunakan SWR Cache
     */
    async getAllReports(daerahFilter = null) {
        // Jana kunci unik, abaikan daerahFilter dari kunci kerana tapisan daerah 
        // dilakukan di atas data penuh (client-side) di fail `libat_urus.js`. 
        // Kita simpan SATU salinan penuh pangkalan data di cache.
        const cacheKey = IDBCache.generateSecureKey('lu_all', true);

        const fetchFactory = async () => {
            const db = getDatabaseClient();
            if (!db) throw new Error("Sambungan pangkalan data disekat.");

            // 1. Ambil data Libat Urus
            const { data: libatUrusData, error: libatUrusError } = await db
                .from(this.tableName)
                .select('*')
                .order('tarikh_laksana', { ascending: false });

            if (libatUrusError) throw new Error(libatUrusError.message);

            // 2. Ambil data rujukan sekolah untuk cantuman
            const { data: schoolData, error: schoolError } = await db
                .from('smpid_sekolah_data')
                .select('kod_sekolah, nama_sekolah, daerah');

            if (schoolError) throw new Error(schoolError.message);

            // 3. Bina pemetaan berindeks (Hash Map)
            const schoolMap = {};
            if (schoolData) {
                schoolData.forEach(s => {
                    schoolMap[s.kod_sekolah] = { nama_sekolah: s.nama_sekolah, daerah: s.daerah };
                });
            }

            // 4. Cantumkan secara In-Memory
            return libatUrusData.map(item => ({
                ...item,
                school: schoolMap[item.kod_sekolah] || null
            }));
        };

        // Tunggu data diproses oleh SWR
        const allData = await IDBCache.staleWhileRevalidate(cacheKey, fetchFactory, null, 60);

        // Lakukan post-filter (sekiranya dipanggil dengan daerahFilter) selepas mendapat data
        if (daerahFilter) {
            const normalizedDaerah = daerahFilter.trim().toUpperCase();
            return allData.filter(item => 
                item.school && item.school.daerah && item.school.daerah.toUpperCase() === normalizedDaerah
            );
        }

        return allData;
    }

    /**
     * Mengambil laporan sekolah menggunakan SWR Cache
     */
    async getReportsBySchool(kodSekolah) {
        const cacheKey = IDBCache.generateSecureKey(`lu_school_${kodSekolah}`, true);

        const fetchFactory = async () => {
            const db = getDatabaseClient();
            if (!db) throw new Error("Sambungan pangkalan data disekat.");

            const { data: libatUrusData, error: libatUrusError } = await db
                .from(this.tableName)
                .select('*')
                .eq('kod_sekolah', kodSekolah)
                .order('tarikh_laksana', { ascending: false });

            if (libatUrusError) throw new Error(libatUrusError.message);

            const { data: schoolData, error: schoolError } = await db
                .from('smpid_sekolah_data')
                .select('nama_sekolah, daerah')
                .eq('kod_sekolah', kodSekolah)
                .single();

            const schoolObj = (!schoolError && schoolData) ? schoolData : null;

            return libatUrusData.map(item => ({
                ...item,
                school: schoolObj
            }));
        };

        return await IDBCache.staleWhileRevalidate(cacheKey, fetchFactory, null, 60);
    }

    async deleteReport(id) {
        const db = getDatabaseClient();
        if (!db) throw new Error("Sambungan pangkalan data disekat.");

        // Sebelum padam, ambil kod sekolah rekod ini untuk invalidasi
        const { data: record } = await db.from(this.tableName).select('kod_sekolah').eq('id', id).single();

        const { error } = await db
            .from(this.tableName)
            .delete()
            .eq('id', id);

        if (error) {
            console.error(`Error deleting report with ID ${id}:`, error);
            throw new Error(error.message);
        }

        // Cache Invalidation (Surgical)
        await IDBCache.invalidateByPrefix('GLOBAL_lu_all'); 
        if (record && record.kod_sekolah) {
            await IDBCache.invalidateByPrefix(`GLOBAL_lu_school_${record.kod_sekolah}`);
        }

        return true;
    }

    async evaluatePenataranCriteria(kodSekolah, tahunPenataran = new Date().getFullYear()) {
        const normalizedKod = String(kodSekolah || '').trim().toUpperCase();
        const assessmentYear = parseInt(tahunPenataran, 10) || new Date().getFullYear();
        const targetYear = assessmentYear - 1;

        if (!normalizedKod) {
            return {
                kod_sekolah: '',
                assessmentYear,
                targetYear,
                hasReport: false,
                count: 0,
                statusLabel: 'TIADA',
                score: 0
            };
        }

        const db = getDatabaseClient();
        if (!db) throw new Error("Sambungan pangkalan data disekat.");

        const startDate = `${targetYear}-01-01`;
        const endDate = `${targetYear}-12-31`;

        const { data, error } = await db
            .from(this.tableName)
            .select('id, tarikh_laksana')
            .eq('kod_sekolah', normalizedKod)
            .gte('tarikh_laksana', startDate)
            .lte('tarikh_laksana', endDate);

        if (error) {
            throw new Error(error.message);
        }

        const reports = Array.isArray(data) ? data : [];
        const count = reports.length;
        const hasReport = count > 0;

        return {
            kod_sekolah: normalizedKod,
            assessmentYear,
            targetYear,
            hasReport,
            count,
            statusLabel: hasReport ? 'ADA' : 'TIADA',
            score: hasReport ? 3 : 0
        };
    }

    async getPenataranCriteriaMap(tahunPenataran = new Date().getFullYear()) {
        const assessmentYear = parseInt(tahunPenataran, 10) || new Date().getFullYear();
        const targetYear = assessmentYear - 1;

        const db = getDatabaseClient();
        if (!db) throw new Error("Sambungan pangkalan data disekat.");

        const startDate = `${targetYear}-01-01`;
        const endDate = `${targetYear}-12-31`;

        const { data, error } = await db
            .from(this.tableName)
            .select('kod_sekolah, tarikh_laksana')
            .gte('tarikh_laksana', startDate)
            .lte('tarikh_laksana', endDate);

        if (error) {
            throw new Error(error.message);
        }

        const countsBySchool = {};
        (Array.isArray(data) ? data : []).forEach((row) => {
            const kod = String(row && row.kod_sekolah ? row.kod_sekolah : '').trim().toUpperCase();
            if (!kod) {
                return;
            }
            countsBySchool[kod] = (countsBySchool[kod] || 0) + 1;
        });

        const bySchool = {};
        Object.entries(countsBySchool).forEach(([kod, count]) => {
            bySchool[kod] = {
                kod_sekolah: kod,
                assessmentYear,
                targetYear,
                hasReport: count > 0,
                count,
                statusLabel: count > 0 ? 'ADA' : 'TIADA',
                score: count > 0 ? 3 : 0
            };
        });

        return {
            assessmentYear,
            targetYear,
            bySchool
        };
    }
}

export const libatUrusService = new LibatUrusService();