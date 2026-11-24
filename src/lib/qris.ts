/**
 * Open-source EMVCo QRIS / GoPay Dynamic Payload Generator & CRC-16/CCITT-FALSE Checksum
 * Compatible with Indonesian Bank Indonesia QRIS specification (ID).
 */

function formatTlv(tag: string, value: string): string {
  const len = value.length.toString().padStart(2, '0');
  return `${tag}${len}${value}`;
}

export function computeCrc16Ccitt(payload: string): string {
  let crc = 0xffff;
  for (let i = 0; i < payload.length; i++) {
    crc ^= payload.charCodeAt(i) << 8;
    for (let j = 0; j < 8; j++) {
      if ((crc & 0x8000) !== 0) {
        crc = ((crc << 1) ^ 0x1021) & 0xffff;
      } else {
        crc = (crc << 1) & 0xffff;
      }
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

export interface QrisGenerateParams {
  merchantId: string; // e.g. NMID or GoPay merchant PAN
  merchantName: string;
  merchantCity: string;
  amountIdr: number;
  referenceCode: string;
}

export function generateDynamicQrisPayload(params: QrisGenerateParams): string {
  const cleanName = params.merchantName.replace(/[^A-Za-z0-9 ]/g, '').slice(0, 25) || 'LENSASTUDIO';
  const cleanCity = params.merchantCity.replace(/[^A-Za-z0-9 ]/g, '').slice(0, 15) || 'JAKARTA';
  const cleanMid = params.merchantId.replace(/[^A-Za-z0-9]/g, '').slice(0, 19) || 'ID1020030040500';
  const amountStr = Math.max(1000, Math.round(params.amountIdr)).toString();

  // Tag 26: Merchant Account Information (GoPay / QRIS ID Domestic)
  const maiSub =
    formatTlv('00', 'ID.CO.GOPAY.WWW') +
    formatTlv('01', `936009143${cleanMid.slice(-10)}`) +
    formatTlv('02', cleanMid) +
    formatTlv('03', 'UMI');

  // Tag 51: National Merchant ID (NMID)
  const nmidSub =
    formatTlv('00', 'ID.CO.QRIS.WWW') +
    formatTlv('02', cleanMid) +
    formatTlv('03', 'UMI');

  // Tag 62: Additional Data Field (Invoice / Booking Code)
  const additionalData = formatTlv('01', params.referenceCode.slice(0, 25));

  const bodyWithoutCrc =
    formatTlv('00', '01') + // Payload Format Indicator
    formatTlv('01', '12') + // Point of Initiation Method: 12 = Dynamic QRIS
    formatTlv('26', maiSub) +
    formatTlv('51', nmidSub) +
    formatTlv('52', '7221') + // MCC 7221: Photographic Studios
    formatTlv('53', '360') + // ISO 4217 Currency Code: IDR (360)
    formatTlv('54', amountStr) +
    formatTlv('58', 'ID') +
    formatTlv('59', cleanName.toUpperCase()) +
    formatTlv('60', cleanCity.toUpperCase()) +
    formatTlv('61', '10110') +
    formatTlv('62', additionalData) +
    '6304';

  const crc = computeCrc16Ccitt(bodyWithoutCrc);
  return `${bodyWithoutCrc}${crc}`;
}
