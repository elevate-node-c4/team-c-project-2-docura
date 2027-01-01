import PDFDocument from 'pdfkit';
import sharp from 'sharp';
import { MAX_PAGES, pdfBytes, toPdfAndImage } from './prescription-file';

const notAccepted = { response: { code: 'PRESCRIPTION_FILE_NOT_ACCEPTED' } };

function pdfWithPages(count: number, options = {}) {
  const document = new PDFDocument({ size: 'A5', ...options });
  document.text('Page 1');
  for (let page = 2; page <= count; page++) {
    document.addPage().text(`Page ${page}`);
  }
  return pdfBytes(document);
}

const redPicture = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: '#c00000' } });

/** How dark one part of the image is: 0 is black and 255 is white. */
async function darkestPixel(image: Buffer, area: sharp.Region) {
  const { channels } = await sharp(
    await sharp(image).extract(area).toBuffer(),
  ).stats();
  return channels[0].min;
}

describe('a PDF', () => {
  it('is kept as it is, and also becomes a JPEG', async () => {
    const file = await pdfWithPages(1);
    const { pdf, image } = await toPdfAndImage(file);
    expect(pdf.equals(file)).toBe(true);
    const picture = await sharp(image).metadata();
    expect(picture.format).toBe('jpeg');
    expect(picture.height).toBeGreaterThan(1990);
  });

  it('shows every page in the image, under each other', async () => {
    const one = sharp((await toPdfAndImage(await pdfWithPages(1))).image);
    const two = sharp((await toPdfAndImage(await pdfWithPages(2))).image);
    const [first, both] = [await one.metadata(), await two.metadata()];
    expect(both.width).toBe(first.width);
    expect(both.height).toBe(first.height * 2);

    // The second page is not empty: its text is there.
    const secondPage = {
      left: 0,
      top: first.height,
      width: first.width,
      height: first.height,
    };
    const { image } = await toPdfAndImage(await pdfWithPages(2));
    expect(await darkestPixel(image, secondPage)).toBeLessThan(60);
  });

  it('keeps text that was typed into a form', async () => {
    const document = new PDFDocument({ size: [300, 200], margin: 0 });
    document.font('Helvetica').initForm();
    document.formText('medicine', 20, 100, 200, 40, { value: 'Example 500' });
    const { image } = await toPdfAndImage(await pdfBytes(document));
    const whole = { left: 0, top: 0, width: 2000, height: 1333 };
    expect(await darkestPixel(image, whole)).toBeLessThan(60);
  });

  it(`can have up to ${MAX_PAGES} pages`, async () => {
    await expect(
      toPdfAndImage(await pdfWithPages(MAX_PAGES)),
    ).resolves.toBeDefined();
    await expect(
      toPdfAndImage(await pdfWithPages(MAX_PAGES + 1)),
    ).rejects.toMatchObject(notAccepted);
  });
});

describe('a picture', () => {
  it.each(['png', 'jpeg'] as const)('%s also becomes a PDF', async (format) => {
    const file = await redPicture(300, 400).toFormat(format).toBuffer();
    const { pdf, image } = await toPdfAndImage(file);
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect((await sharp(image).metadata()).format).toBe('jpeg');

    // Reading our own PDF again shows the picture: it is red in the middle.
    const again = await sharp((await toPdfAndImage(pdf)).image)
      .extract({ left: 700, top: 1000, width: 10, height: 10 })
      .stats();
    expect(again.dominant.r).toBeGreaterThan(150);
    expect(again.dominant.g).toBeLessThan(50);
  });

  it('is turned the right way up, and loses hidden data like its location', async () => {
    const file = await redPicture(400, 200)
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer();
    const picture = await sharp((await toPdfAndImage(file)).image).metadata();
    expect([picture.width, picture.height]).toEqual([200, 400]);
    expect(picture.exif).toBeUndefined();
  });
});

describe('refuses', () => {
  it.each([
    ['an empty file', () => Buffer.alloc(0)],
    ['a text file', () => Buffer.from('Take one a day')],
    ['a GIF', () => redPicture(10, 10).gif().toBuffer()],
    ['a broken PDF', () => Buffer.from('%PDF-1.7 nothing here')],
    ['a PDF with a password', () => pdfWithPages(1, { userPassword: 'x' })],
    [
      'half of a JPEG',
      async () =>
        (await redPicture(900, 900).jpeg().toBuffer()).subarray(0, 900),
    ],
  ])('%s', async (_name, file) => {
    await expect(toPdfAndImage(await file())).rejects.toMatchObject(
      notAccepted,
    );
  });
});
