const puppeteer = require('puppeteer');
const fs = require('fs');

const PROFILE_URL = 'https://p.eagate.573.jp/game/sdvx/vii/playdata/profile/index.html';
const REGISTER_URL = 'https://vaddict.b35.jp/regist_nabla.php';

const LAST_PLAY_DATE_FILE = 'last_play_date.txt';

(async () => {
    console.log("Starting Vaddict Auto Updater...");

    const M573SSID = process.env.M573SSID;
    if (!M573SSID) {
        console.error("Error: M573SSID environment variable is missing.");
        process.exit(1);
    }

    const browser = await puppeteer.launch({
        headless: "new",
        args: ['--no-sandbox', '--disable-setuid-sandbox']
    });

    try {
        const page = await browser.newPage();

        // Set Cookie
        await page.setCookie({
            name: 'M573SSID',
            value: M573SSID,
            url: PROFILE_URL,
            path: '/',
            secure: true,
        });

        // Navigate to SDVX Profile
        console.log("Navigating to SDVX Profile...");
        const profileResponse = await page.goto(PROFILE_URL, { waitUntil: 'domcontentloaded' });
        const profileUrl = new URL(page.url());
        const expectedProfile = new URL(PROFILE_URL);
        if (!profileResponse?.ok() || profileUrl.origin !== expectedProfile.origin ||
            profileUrl.pathname !== expectedProfile.pathname) {
            throw new Error('Could not open the SDVX profile. Check network access and M573SSID.');
        }

        // --- Check Last Play Date ---
        console.log("Checking Last Play Date...");
        
        // Extract Last Play Date from the page
        const lastPlayDate = await page.evaluate(() => {
             // Look for the element with text "最終プレー日時" and get its sibling/value
             // Based on sample: <div class="profile_col">最終プレー日時</div> <div class="profile_cnt">2026/02/09 21:09:41</div>
             const labels = Array.from(document.querySelectorAll('.profile_col'));
             const label = labels.find(el => el.textContent.includes('最終プレー日時'));
             if (label && label.nextElementSibling) {
                 return label.nextElementSibling.textContent.trim();
             }
             return null;
        });

        if (!lastPlayDate) {
            console.warn("Warning: Could not find Last Play Date on profile page. Proceeding with update anyway.");
        } else {
            console.log(`Current Last Play Date: ${lastPlayDate}`);
            
            // Read stored last play date
            let storedLastPlayDate = '';
            try {
                if (fs.existsSync(LAST_PLAY_DATE_FILE)) {
                    storedLastPlayDate = fs.readFileSync(LAST_PLAY_DATE_FILE, 'utf8').trim();
                    console.log(`Stored Last Play Date: ${storedLastPlayDate}`);
                }
            } catch (err) {
                console.log("No stored last play date found or read error.");
            }

            if (lastPlayDate === storedLastPlayDate) {
                console.log("Last Play Date matches. No new play data. Skipping update.");
                return;
            }
        }
        
        console.log("New play data detected (or first run). Proceeding with update...");

        console.log("Injecting data collection script...");

        // The scheduled job runs the collection step directly, corresponding to
        // confirming the official bookmarklet's score collection prompt.
        const collectScores = () => page.evaluate(async (registerUrl) => {
            const BASE_URL = "https://p.eagate.573.jp/game/sdvx/vii/playdata/";
            const INDEX_PATH = "index.html";
            const PLAYER_PATH = "profile/index.html";
            const MUSIC_PATH = "musicdata/index.html";

            const data = {
                profile: "",
                musicdata_list: []
            };

            const _sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
            const getRandomInt = (min, max) => Math.floor(Math.random() * (max - min) + min);

            const fetchHTML = async (url, referer_url) => {
                const response = await fetch(url, { cache: "no-store", referrer: referer_url, credentials: "include" });
                if (!response.ok) {
                    throw new Error(`SDVX returned HTTP ${response.status}.`);
                }
                const receivedUrl = new URL(response.url);
                const requestedUrl = new URL(url);
                if (receivedUrl.origin !== requestedUrl.origin || receivedUrl.pathname !== requestedUrl.pathname) {
                    throw new Error('SDVX redirected the data request. Check M573SSID.');
                }
                return response.text();
            };

            const getMusicData = async (page) => {
                const url = `${BASE_URL}${MUSIC_PATH}?&sort=0&page=${page}`;
                return fetchHTML(url, BASE_URL + MUSIC_PATH + "?page=1&sort=0");
            };

            const createAndSubmitForm = (data) => {
                const form = document.createElement('form');
                form.method = 'POST';
                form.action = registerUrl;
                form.style.display = 'none';

                for (const key in data) {
                    if (data.hasOwnProperty(key)) {
                        const textarea = document.createElement('textarea');
                        textarea.name = key;
                        textarea.value = Array.isArray(data[key]) ? data[key].join("\n") : data[key];
                        form.appendChild(textarea);
                    }
                }

                document.body.appendChild(form);
                form.submit();
            };

            // Main Execution Logic
            try {
                // 1. Fetch Profile
                console.log("Fetching Profile...");
                data.profile = await fetchHTML(BASE_URL + PLAYER_PATH, BASE_URL + INDEX_PATH);

                // 2. Fetch Music Index to determine pages
                console.log("Fetching Music Index...");
                const music_index = await fetchHTML(BASE_URL + MUSIC_PATH, BASE_URL + PLAYER_PATH);

                const basicCourseWarning = /このサービスはe-amusement ベーシックコースの加入が必要です[｡。]/;
                const garbledBasicCourseWarning = '縺薙�繧ｵ繝ｼ繝薙せ縺ｯe-amusement 繝吶�繧ｷ繝�け繧ｳ繝ｼ繧ｹ縺ｮ蜉�蜈･縺悟ｿ�ｦ√〒縺呻ｽ｡';
                if (basicCourseWarning.test(music_index) || music_index.includes(garbledBasicCourseWarning)) {
                    throw new Error("Basic Course subscription required.");
                }

                // 3. Determine page count from the #search_page select, then fetch all pages
                const parser = new DOMParser();
                const doc = parser.parseFromString(music_index, 'text/html');
                const select = doc.querySelector('#search_page');

                if (select && select.options.length > 0) {
                    const lastValue = select.options[select.options.length - 1].value;
                    const maxPage = Number(lastValue) + 1;

                    for (let k = 1; k < maxPage; k++) {
                        console.log(`Fetching Music Data page ${k}/${maxPage - 1}...`);
                        const dataPage = await getMusicData(k);
                        data.musicdata_list.push(dataPage);
                        await _sleep(getRandomInt(600, 1100));
                    }
                } else {
                    console.log("Fetching Music Data page 1/1...");
                    const dataPage = await getMusicData(1);
                    data.musicdata_list.push(dataPage);
                }

                // 4. Submit
                console.log("Submitting data to Vaddict...");
                createAndSubmitForm(data);

            } catch (error) {
                console.error("In-browser error:", error);
                // Propagate error to Puppeteer context if possible, or handle it
                throw error;
            }
        }, REGISTER_URL);

        const [reviewResponse] = await Promise.all([
            page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 180000 }),
            collectScores()
        ]);
        const registerUrl = new URL(REGISTER_URL);
        const reviewUrl = new URL(page.url());
        if (!reviewResponse?.ok() || reviewUrl.origin !== registerUrl.origin ||
            reviewUrl.pathname !== registerUrl.pathname || await page.$('main .error')) {
            throw new Error('Vaddict rejected the submitted score data.');
        }

        const registerButton = await page.evaluateHandle(() => {
            const buttons = document.querySelectorAll('form button, form input[type="submit"], form input[type="button"]');
            return Array.from(buttons).find(button =>
                !button.disabled && (button.value?.trim() === '登録する' ||
                    button.textContent.trim() === '登録する')
            ) ?? null;
        });
        const button = registerButton.asElement();
        if (!button) {
            await registerButton.dispose();
            throw new Error('The Vaddict registration page did not offer the 「登録する」 button.');
        }

        const [resultResponse] = await Promise.all([
            page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 30000 }),
            button.click()
        ]);
        const registered = await page.evaluate((origin) => {
            if (location.origin !== origin || document.querySelector('main .error')) {
                return false;
            }
            const isUserPage = (url) => url.origin === origin &&
                url.pathname === '/user.php' && /^SV-\d{4}-\d{4}$/.test(url.searchParams.get('player_id') ?? '');
            return isUserPage(new URL(location.href)) ||
                Array.from(document.querySelectorAll('main a[href]')).some(link => isUserPage(new URL(link.href)));
        }, registerUrl.origin);

        if (!resultResponse?.ok() || !registered) {
            throw new Error('Vaddict did not confirm registration with a player page link.');
        }

        console.log('Vaddict registration confirmed.');
        if (lastPlayDate) {
            fs.writeFileSync(LAST_PLAY_DATE_FILE, lastPlayDate, 'utf8');
            console.log(`Updated stored Last Play Date to: ${lastPlayDate}`);
        }
    } catch (err) {
        console.error('Fatal Error:', err);
        process.exitCode = 1;
    } finally {
        await browser.close();
    }
})().catch(error => {
    console.error('Could not run the updater:', error);
    process.exitCode = 1;
});
