#!/usr/bin/env node

const { JSDOM } = require("jsdom");
const { exec: realexec, execFile } = require("child_process");
const fs = require("fs");
const process = require('process');

const args = process.argv.slice(2);
const configPath = args.find(a => !a.startsWith('--'));

if (!configPath) {
    console.log("用法：wenku.js {config.json} [--vertical|--horizontal]");
    return;
}

const CONFIG = JSON.parse(fs.readFileSync( configPath ));
const BASEDIR = './build';

// 排版方向：直書（垂直排版、右到左閱讀）或橫書（水平排版、左到右閱讀）
// 優先序：CLI 參數 > config.vertical > 預設直書
if (args.includes('--vertical')) {
    CONFIG.vertical = true;
} else if (args.includes('--horizontal')) {
    CONFIG.vertical = false;
} else if (undefined === CONFIG.vertical) {
    CONFIG.vertical = true;
}
CONFIG.vertical = !!CONFIG.vertical;

CONFIG.removeExtra = [];

main();

////////////////////////////////////////////////////////

async function main() {
    fs.existsSync(BASEDIR) || fs.mkdirSync(BASEDIR);

    if (CONFIG.cover && CONFIG.cover.match(/https?:\/\//)) {
        let coverLocalPath = `${BASEDIR}/tmpcover.jpg`;
        let response = await fetchOk(CONFIG.cover);
        await fs.promises.writeFile(coverLocalPath, Buffer.from(await response.arrayBuffer()));
        CONFIG.cover = coverLocalPath;
        CONFIG.removeExtra.push('tmpcover.jpg');
    }

    const files = [];
    for (const idx in CONFIG.urls) {
        files.push(await url2Markdown(CONFIG.urls[idx], idx));
        await sleep(2500);
    }

    await makeSummary(files);
    await makeEpub(files);
    await removeTmpFiles(files);

    console.log('完成');
}

////////////////////////////////////////////////////////

async function url2Markdown(url, idx) {
    console.log(`正在撈取 ${url}`);
    idx++; // 0 based 轉換成 1 based

    // 抓 html
    let html = await fetchHtml(url);

    // 解析 HTML，轉換成像是 markdown 的東西
    let { document } = new JSDOM(html).window;

    let title = document.querySelector('#title').textContent || `第 ${idx} 章`;

    let content = document.querySelector('#content');
    content.querySelectorAll('#contentdp').forEach(e => {
        content.removeChild(e);
    })

    content = content.textContent
        .replace(/\u00a0/g, "")
        .replace(/^[*●]+$/gm, "----")
        .trim();
    content = `# ${title} {#ch${idx}}\n\n${content}\n`;

    // 存檔
    let filename = `${idx}.md`.padStart(6, '0');
    await text2File(`${BASEDIR}/${filename}`, content);

    // 收尾
    console.log(`已儲存 ${filename}，標題：${title}`);
    return {filename: filename, title: title, idx: idx};
}

async function makeSummary(files){
    let text = "## 目錄 {epub:type=index}\n\n";
    files.forEach(file => {
        text += `* [${file['title']}](#ch${file['idx']})\n`
    });

    let p1 = text2File(`${BASEDIR}/SUMMARY.md`, text);

    text = "---\n";
    for (let field in CONFIG.metadata) {
        text += `${field}: ${JSON.stringify(CONFIG.metadata[field])}\n`;
    }
    text += "...\n"
    let p2 = text2File(`${BASEDIR}/title.yaml`, text);

    return Promise.all([p1, p2]);
}

async function removeTmpFiles(files){
    files = files.map(file => file.filename);
    files.push('SUMMARY.md');
    files.push('title.yaml');

    CONFIG.removeExtra.forEach(f => files.push(f));

    return exec(`rm ${BASEDIR}/${files.join(` ${BASEDIR}/`)}`);
}

async function makeEpub(files){
    let docs = ['title.yaml', 'SUMMARY.md'];
    files.forEach(file => docs.push(file.filename));

    let cssFiles = ['style/main.css'];
    let params = [
        '-t epub3',
        `-o "${BASEDIR}/${CONFIG.outfile}.epub"`,
    ];

    if (CONFIG.vertical) {
        // 直書：文字垂直排版 + 右到左翻頁
        cssFiles.push('style/vertical.css');
        params.push('-M page-progression-direction=rtl');
    } else {
        // 橫書：文字水平排版 + 左到右翻頁
        params.push('-M page-progression-direction=ltr');
    }

    cssFiles.forEach(css => params.push(`--css ${css}`));

    if (CONFIG.cover) {
        params.push(`--epub-cover-image ${CONFIG.cover}`);
    }

    let cmd = `pandoc ${params.join(' ')} ${BASEDIR}/${docs.join(` ${BASEDIR}/`)}`;
    console.log(`排版方向：${CONFIG.vertical ? '直書（垂直排版、右到左閱讀）' : '橫書（水平排版、左到右閱讀）'}`);
    console.log(cmd);

    return exec(cmd);
}

async function fetchHtml(url) {
    let response = await fetchOk(url);
    let html = new TextDecoder('gb18030').decode(await response.arrayBuffer());
    return opencc(html);
}

// 不用 curl：Cloudflare 會依連線特徵直接回 403 擋掉 curl，Node 的 fetch 則可以通過
async function fetchOk(url) {
    let response = await fetch(url);
    if (!response.ok) {
        throw new Error(`${url} 回應 HTTP ${response.status}，可能被 Cloudflare 擋下`);
    }
    return response;
}

async function text2File(filename, content) {
    return new Promise( (resolve, reject) => {
        fs.writeFile(filename, content, err => {
            if (err) {
                reject(err);
                return;
            }
            resolve();
        })
    });
}

async function exec(cmd) {
    return new Promise((resolve, reject) => {
        realexec(cmd, (error, stdout, stderr) => {
            let  bad = (error ? error.message : null) || stderr;
            if (bad) {
                reject(bad);
                return;
            }
            resolve(stdout);
        });
    });
}

// 簡轉繁
async function opencc(text) {
    return new Promise((resolve, reject) => {
        let child = execFile('opencc', { maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) => {
            let  bad = (error ? error.message : null) || stderr;
            if (bad) {
                reject(bad);
                return;
            }
            resolve(stdout);
        });
        child.stdin.end(text);
    });
}

var escapeDocument;
function escapeHtml(dirtyText){
    escapeDocument = escapeDocument || new JSDOM().window.document;
    let p = escapeDocument.createElement('p');
    p.textContent = dirtyText;
    return p.innerHTML;
}

async function sleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
