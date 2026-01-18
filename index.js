const path = require('path');
const { S3Client } = require('@aws-sdk/client-s3');
const { Upload } = require('@aws-sdk/lib-storage');
const sharp = require('sharp');
const glob = require('glob');
const pMap = require('p-map');
const yargs = require('yargs/yargs');
const { hideBin } = require('yargs/helpers');
const os = require('os');

// Parse command line arguments
const argv = yargs(hideBin(process.argv))
  .option('bucket', { type: 'string', demandOption: true, describe: 'S3 Bucket Name' })
  .option('region', { type: 'string', default: 'us-east-1', describe: 'AWS Region' })
  .option('key', { type: 'string', demandOption: true, describe: 'AWS Access Key ID' })
  .option('secret', { type: 'string', demandOption: true, describe: 'AWS Secret Access Key' })
  .option('dir', { type: 'string', demandOption: true, describe: 'Path to folder containing images' })
  .option('mode', { 
    choices: ['webp', 'jpeg-high', 'jpeg-normal'], 
    default: 'webp', 
    describe: 'Compression mode: webp (default), jpeg-high, or jpeg-normal' 
  })
  .argv;

// Initialize S3 Client
const s3Client = new S3Client({
  region: argv.region,
  credentials: {
    accessKeyId: argv.key,
    secretAccessKey: argv.secret,
  },
});

const SUPPORTED_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.tiff', '.webp', '.avif', '.heic'];

async function run() {
  console.log(`🚀 Starting scan of directory: ${argv.dir}`);
  console.log(`🎨 Mode: ${argv.mode.toUpperCase()}`);

  const searchPath = path.join(argv.dir, '**/*').replace(/\\/g, '/');
  const files = glob.sync(searchPath).filter(file => {
    return SUPPORTED_EXTENSIONS.includes(path.extname(file).toLowerCase());
  });

  if (files.length === 0) {
    console.log('No images found!');
    return;
  }

  console.log(`📸 Found ${files.length} images.`);
  
  // Calculate concurrency: Leave 1 CPU core free
  const cpuCount = os.cpus().length;
  const concurrency = Math.max(1, cpuCount - 1);
  console.log(`⚡ Processing with concurrency: ${concurrency} parallel streams`);

  let successCount = 0;
  let failCount = 0;

  await pMap(files, async (filePath) => {
    try {
      const relativePath = path.relative(argv.dir, filePath);
      let transformStream;
      let outputExt;
      let contentType;

      // Configure Sharp based on mode
      const pipeline = sharp(filePath);

      switch (argv.mode) {
        case 'jpeg-high':
          // Quality 90, keep metadata, 4:4:4 subsampling (best color accuracy)
          transformStream = pipeline.jpeg({ 
            quality: 90, 
            mozjpeg: true, 
            chromaSubsampling: '4:4:4' 
          });
          outputExt = '.jpg';
          contentType = 'image/jpeg';
          break;

        case 'jpeg-normal':
          // Quality 75 (standard), mozjpeg compression
          transformStream = pipeline.jpeg({ 
            quality: 75, 
            mozjpeg: true 
          });
          outputExt = '.jpg';
          contentType = 'image/jpeg';
          break;

        case 'webp':
        default:
          // Near lossless WebP (best balance of size/quality)
          transformStream = pipeline.webp({ 
            nearLossless: true, 
            quality: 80, 
            effort: 4 
          });
          outputExt = '.webp';
          contentType = 'image/webp';
          break;
      }

      // Replace original extension with new extension
      const s3Key = relativePath.replace(/\.[^/.]+$/, "") + outputExt;

      const upload = new Upload({
        client: s3Client,
        params: {
          Bucket: argv.bucket,
          Key: s3Key,
          Body: transformStream,
          ContentType: contentType,
        },
      });

      await upload.done();
      
      successCount++;
      console.log(`✅ [${successCount}/${files.length}] Uploaded: ${s3Key}`);

    } catch (error) {
      failCount++;
      console.error(`❌ Failed: ${filePath}`, error.message);
    }
  }, { concurrency: concurrency });

  console.log('\n--- Finished ---');
  console.log(`Total Success: ${successCount}`);
  console.log(`Total Failures: ${failCount}`);
}

run().catch(err => console.error(err));