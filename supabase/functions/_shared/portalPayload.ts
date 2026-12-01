/**
 * The portal's two document-upload requests. Built here so the function (truPortal.ts) and the file
 * relay send exactly the same thing. Web-standard APIs only.
 */

export const INVOICE_IMAGE_PATH = '/api/UploadInvoiceImages';
export const INVOICE_INPUT_PATH = '/api/FactorsoftUploadforCreateInvoice';

export const PORTAL_JSON_HEADERS = { 'Content-Type': 'application/json;charset=UTF-8', Accept: 'application/json' };

/** The portal wants every JSON body wrapped as a string under "data". */
export const portalJson = (body: unknown): string => JSON.stringify({ data: JSON.stringify(body) });

export interface PortalUploader {
  username: string;
  apiKey: string;
}

export interface PortalUploadFile {
  name: string;
  type: string;
  base64: string;
}

/** A document added to an invoice. */
export const invoiceImageBody = (who: PortalUploader, invoiceKey: number, file: PortalUploadFile) => ({
  username: who.username,
  token: who.apiKey,
  applicationId: 'TRUFUNDING',
  action: 'UPLOAD_IMAGE',
  refKey: invoiceKey,
  note: 'upload image',
  dataInput: JSON.stringify({
    base64String: file.base64,
    FileName: file.name,
    FileType: file.type,
  }),
});

/** A document attached to a created invoice that is not processed yet. */
export const invoiceInputBody = (
  who: PortalUploader,
  invoiceInputId: number,
  shipmentNum: number,
  file: PortalUploadFile,
  sequence: number,
  total: number
) => ({
  user: who.username,
  token: who.apiKey,
  ShipmentNum: shipmentNum,
  FileName: file.name,
  extra_info: file.type,
  sequence_number: sequence,
  total_files: total,
  base64String: file.base64,
  InvoiceInputId: invoiceInputId,
});
