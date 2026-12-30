import { PDFiumLibrary } from '@hyzyla/pdfium';
import PDFDocument from 'pdfkit';
import sharp from 'sharp';
import { AppException } from '../../common/errors/app.exception';
import { PrescriptionErrors } from './prescription.errors';

export const MAX_PAGES = 5;
const PAGE_PIXELS = 2000; // the longest side of a page in the image

export type PrescriptionFiles = { pdf: Buffer; image: Buffer };

/**
 * Takes the uploaded PDF, PNG or JPEG and returns it as a PDF and as a JPEG image.
 *
 * This happens once, during the upload. A broken file is refused there, and the
 * patient's download only reads a file that is known to be good.
 */
export async function toPdfAndImage(file: Buffer): Promise<PrescriptionFiles> {
  const type = fileType(file);
  if (!type) {
    throw PrescriptionErrors.fileNotAccepted('Send a PDF, PNG or JPEG file.');
  }
  try {
    if (type === 'pdf') return { pdf: file, image: await pdfToImage(file) };
    const image = await cleanImage(file);
    return { pdf: await imageToPdf(image), image };
  } catch (error) {
    if (error instanceof AppException) throw error;
    throw PrescriptionErrors.fileNotAccepted(
      'This file is damaged or protected with a password.',
    );
  }
}

/** Looks at the first bytes. The file's name and content type can be wrong. */
function fileType(file: Buffer): 'pdf' | 'image' | null {
  const start = file.subarray(0, 8).toString('latin1');
  if (start.startsWith('%PDF-')) return 'pdf';
  const isPng = start === '\x89PNG\r\n\x1a\n';
  const isJpeg = start.startsWith('\xff\xd8\xff');
  return isPng || isJpeg ? 'image' : null;
}

/** Turns a sideways phone photo the right way up, and removes data like its location. */
function cleanImage(file: Buffer): Promise<Buffer> {
  return sharp(file)
    .autoOrient()
    .flatten({ background: 'white' })
    .jpeg({ quality: 90 })
    .toBuffer();
}

function imageToPdf(image: Buffer): Promise<Buffer> {
  const document = new PDFDocument({ size: 'A4', margin: 0 });
  const { width, height } = document.page;
  document.image(image, 0, 0, {
    fit: [width, height],
    align: 'center',
    valign: 'center',
  });
  return pdfBytes(document);
}

/** Finishes a PDF that was made with pdfkit, and returns the file. */
export function pdfBytes(document: PDFKit.PDFDocument): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    document.on('data', (chunk: Buffer) => chunks.push(chunk));
    document.on('end', () => resolve(Buffer.concat(chunks)));
    document.on('error', reject);
    document.end();
  });
}

/** One image with all the pages under each other, so no page can be missed. */
async function pdfToImage(file: Buffer): Promise<Buffer> {
  const library = await PDFiumLibrary.init();
  try {
    const document = await library.loadDocument(file);
    if (document.getPageCount() > MAX_PAGES) {
      throw PrescriptionErrors.fileNotAccepted(
        `A prescription can have up to ${MAX_PAGES} pages.`,
      );
    }

    const pages: sharp.OverlayOptions[] = [];
    let width = 0;
    let height = 0;
    for (const page of document.pages()) {
      const { originalWidth, originalHeight } = page.getOriginalSize();
      const picture = await page.render({
        scale: PAGE_PIXELS / Math.max(originalWidth, originalHeight),
        renderFormFields: true, // without it, text typed into a form is missing
      });
      pages.push({
        input: Buffer.from(picture.data),
        raw: { width: picture.width, height: picture.height, channels: 4 },
        left: 0,
        top: height,
      });
      width = Math.max(width, picture.width);
      height += picture.height;
    }
    document.destroy();

    return await sharp({
      create: { width, height, channels: 3, background: 'white' },
    })
      .composite(pages)
      .jpeg({ quality: 90 })
      .toBuffer();
  } finally {
    library.destroy();
  }
}
