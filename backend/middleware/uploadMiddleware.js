import multer from 'multer';

// Use memory storage to process uploads directly in memory
const storage = multer.memoryStorage();

// Validate declared file type (the real content is verified again below)
const fileFilter = (req, file, cb) => {
  const allowedTypes = ['image/jpeg', 'image/png', 'image/webp', 'image/jpg'];
  if (allowedTypes.includes(file.mimetype)) {
    cb(null, true);
  } else {
    const err = new Error('Invalid file type. Only JPEG, PNG, and WebP images are allowed.');
    err.statusCode = 400;
    cb(err, false);
  }
};

// Set limits: 5MB maximum file size
const upload = multer({
  storage,
  fileFilter,
  limits: {
    fileSize: 5 * 1024 * 1024, // 5MB
    files: 10, // Maximum 10 images at once
    fields: 40,
    parts: 60,
  },
});

/** Check magic bytes so a renamed/crafted file with a fake mimetype is rejected. */
const hasImageSignature = (buf) => {
  if (!buf || buf.length < 12) return false;
  const jpeg = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  const png =
    buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
    buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a;
  const webp =
    buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP';
  return jpeg || png || webp;
};

const verifySignatures = (req, res, next) => {
  const files = [...(req.files || []), ...(req.file ? [req.file] : [])];
  if (files.some((f) => !hasImageSignature(f.buffer))) {
    return res.status(400).json({
      success: false,
      message: 'One or more files are not valid JPEG, PNG or WebP images.',
    });
  }
  next();
};

export const uploadImages = [upload.array('images', 10), verifySignatures];
export const uploadSingleImage = [upload.single('image'), verifySignatures];

export default upload;
