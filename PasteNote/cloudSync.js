// COS SDK 由 sidebar.html 本地加载。

class CloudSync {
  static uploadQueues = new Map();

  constructor(config) {
    this.cos = new COS({
      SecretId: config.secretId,
      SecretKey: config.secretKey
    });
    this.bucket = config.bucket;
    this.region = config.region;
    this.key = 'PasteNote/PasteNote.json';
    this.queueKey = `${this.bucket}/${this.region}/${this.key}`;
  }

  async upload(data) {
    // 立即生成快照，并按目标文件串行上传，防止较早的请求覆盖较新的笔记。
    const body = JSON.stringify(data);
    const previous = CloudSync.uploadQueues.get(this.queueKey) || Promise.resolve();
    const upload = previous.catch(() => {}).then(() => new Promise((resolve, reject) => {
      this.cos.putObject({
        Bucket: this.bucket,
        Region: this.region,
        Key: this.key,
        ContentType: 'application/json; charset=utf-8',
        Body: body
      }, (err, data) => {
        if (err) reject(err);
        else resolve(data);
      });
    }));
    CloudSync.uploadQueues.set(this.queueKey, upload);
    const cleanup = () => {
      if (CloudSync.uploadQueues.get(this.queueKey) === upload) CloudSync.uploadQueues.delete(this.queueKey);
    };
    upload.then(cleanup, cleanup);
    return upload;
  }

  async download() {
    await CloudSync.uploadQueues.get(this.queueKey)?.catch(() => {});
    return new Promise((resolve, reject) => {
      this.cos.getObject({
        Bucket: this.bucket,
        Region: this.region,
        Key: this.key
      }, (err, data) => {
        if (err) {
          if (err.statusCode === 404) resolve(null);
          else reject(err);
        } else {
          try {
            const notes = JSON.parse(data.Body);
            resolve(notes);
          } catch (e) {
            reject(new Error('云端数据不是有效的 JSON'));
          }
        }
      });
    });
  }
}
