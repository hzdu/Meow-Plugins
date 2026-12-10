// popup-weather.js - 天气功能
// 此文件由 popup.js 拆分而来，请勿手动修改源文件 popup.js
//
// 数据源（原有 60s.ctnis.com 的天气接口因上游城市检索失效，已弃用）：
//   - wttr.in        实时天气 + 城市名解析（支持中文城市名）
//   - open-meteo     未来 7 天预报 + 空气质量（均带 CORS）

// === 天气功能 ===
const weatherLoading = document.getElementById('weather-loading');
const weatherContent = document.getElementById('weather-content');
const weatherError = document.getElementById('weather-error');
const weatherIcon = document.getElementById('weather-icon');
const weatherTemp = document.getElementById('weather-temp');
const weatherDesc = document.getElementById('weather-desc');
const weatherLocation = document.getElementById('weather-location');
const weatherHumidity = document.getElementById('weather-humidity');
const weatherFeels = document.getElementById('weather-feels');
const weatherLifeList = document.getElementById('weather-life-list');
const weatherRefreshBtn = document.getElementById('weather-refresh');
const weatherRetryBtn = document.getElementById('weather-retry');
const weatherCityInput = document.getElementById('weather-city-input');
const weatherCitySearchBtn = document.getElementById('weather-city-search');

let currentWeatherCity = '韶关'; // 默认城市

// 天气图标映射（保留，用于兜底）
const weatherIconMap = {
    'Clear': '☀️', 'Sunny': '☀️',
    'Partly cloudy': '⛅', 'Cloudy': '☁️', 'Overcast': '☁️',
    'Mist': '🌫️', 'Fog': '🌫️', 'Haze': '🌫️',
    'Light rain': '🌧️', 'Rain': '🌧️', 'Heavy rain': '🌧️', 'Patchy rain': '🌧️', 'Drizzle': '🌧️', 'Showers': '🌧️',
    'Thunderstorm': '⛈️', 'Thunder': '⛈️',
    'Light snow': '🌨️', 'Snow': '❄️', 'Heavy snow': '❄️', 'Blizzard': '❄️', 'Sleet': '🌨️',
    'default': '🌤️'
};

function getWeatherIcon(desc) {
    for (const [key, icon] of Object.entries(weatherIconMap)) {
        if (desc && desc.toLowerCase().includes(key.toLowerCase())) return icon;
    }
    return weatherIconMap['default'];
}

// === 数据源配置 ===
const WTTR_BASE = 'https://wttr.in';
const OPEN_METEO_FORECAST = 'https://api.open-meteo.com/v1/forecast';
const OPEN_METEO_AIR = 'https://air-quality-api.open-meteo.com/v1/air-quality';
const coordsCache = {}; // { city: { lat, lon } }

async function fetchJSON(url, timeout = 12000) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeout);
    try {
        const res = await fetch(url, { signal: ctrl.signal });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const text = await res.text();
        return JSON.parse(text);
    } finally {
        clearTimeout(timer);
    }
}

async function fetchWttr(city) {
    const url = `${WTTR_BASE}/${encodeURIComponent(city)}?format=j1&lang=zh`;
    const j = await fetchJSON(url, 15000);
    if (!j || !j.current_condition || !j.current_condition[0]) throw new Error('wttr 无数据');
    return j;
}

// WWO 天气代码 -> 中文 / emoji（wttr.in 实时天气）
const WWO_MAP = {
    '113': '晴', '116': '多云', '119': '阴', '122': '阴天', '143': '薄雾', '176': '局部有雨', '179': '局部有雪',
    '182': '局部雨夹雪', '185': '局部冻雨', '200': '雷阵雨', '227': '吹雪', '230': '暴风雪', '248': '雾', '260': '冻雾',
    '263': '小毛毛雨', '266': '毛毛雨', '281': '冻毛毛雨', '284': '强冻毛毛雨', '293': '局部小雨', '296': '小雨',
    '299': '中雨', '302': '中雨', '305': '大雨', '308': '大雨', '311': '小冻雨', '314': '冻雨', '317': '小雨夹雪',
    '320': '雨夹雪', '323': '局部小雪', '326': '小雪', '329': '局部中雪', '332': '中雪', '335': '局部大雪', '338': '大雪',
    '350': '冰粒', '353': '小阵雨', '356': '阵雨', '359': '暴雨', '362': '小阵雨夹雪', '365': '阵雨夹雪',
    '368': '小阵雪', '371': '阵雪', '374': '冰粒阵', '377': '冰粒阵', '386': '局部雷阵雨', '389': '雷阵雨',
    '392': '局部雷阵雪', '395': '雷阵雪'
};
const WWO_EMOJI = {
    '113': '☀️', '116': '⛅', '119': '☁️', '122': '☁️', '143': '🌫️', '176': '🌧️', '179': '🌨️', '182': '🌨️', '185': '🌧️',
    '200': '⛈️', '227': '🌨️', '230': '❄️', '248': '🌫️', '260': '🌫️', '263': '🌦️', '266': '🌦️', '281': '🌧️', '284': '🌧️',
    '293': '🌦️', '296': '🌧️', '299': '🌧️', '302': '🌧️', '305': '🌧️', '308': '🌧️', '311': '🌧️', '314': '🌧️', '317': '🌨️',
    '320': '🌨️', '323': '🌨️', '326': '🌨️', '329': '🌨️', '332': '❄️', '335': '❄️', '338': '❄️', '350': '🌨️', '353': '🌦️',
    '356': '🌧️', '359': '🌧️', '362': '🌨️', '365': '🌨️', '368': '🌨️', '371': '❄️', '374': '🌨️', '377': '🌨️', '386': '⛈️',
    '389': '⛈️', '392': '⛈️', '395': '⛈️'
};

// WMO 天气代码 -> 中文 / emoji（open-meteo 预报）
const WMO_MAP = {
    0: '晴', 1: '晴间多云', 2: '多云', 3: '阴', 45: '雾', 48: '雾凇', 51: '毛毛雨', 53: '小雨', 55: '中雨',
    56: '冻毛毛雨', 57: '冻雨', 61: '小雨', 63: '中雨', 65: '大雨', 66: '冻雨', 67: '强冻雨',
    71: '小雪', 73: '中雪', 75: '大雪', 77: '雪粒', 80: '小阵雨', 81: '阵雨', 82: '强阵雨',
    85: '阵雪', 86: '强阵雪', 95: '雷阵雨', 96: '雷阵雨伴冰雹', 99: '强雷暴伴冰雹'
};
const WMO_EMOJI = {
    0: '☀️', 1: '🌤️', 2: '⛅', 3: '☁️', 45: '🌫️', 48: '🌫️', 51: '🌦️', 53: '🌦️', 55: '🌧️', 56: '🌧️', 57: '🌧️',
    61: '🌧️', 63: '🌧️', 65: '🌧️', 66: '🌧️', 67: '🌧️', 71: '🌨️', 73: '🌨️', 75: '❄️', 77: '❄️', 80: '🌦️', 81: '🌧️',
    82: '⛈️', 85: '🌨️', 86: '❄️', 95: '⛈️', 96: '⛈️', 99: '⛈️'
};

function wwoZh(code) { return WWO_MAP[String(code)] || '未知'; }
function wwoEmoji(code) { return WWO_EMOJI[String(code)] || '🌤️'; }
function wmoZh(code) { return WMO_MAP[code] || '未知'; }
function wmoEmoji(code) { return WMO_EMOJI[code] || '🌤️'; }

const DIR8 = ['北', '东北', '东', '东南', '南', '西南', '西', '西北'];
function degToZh(deg) {
    if (deg === null || deg === undefined || isNaN(deg)) return '';
    return DIR8[Math.round(deg / 45) % 8];
}
function dir16ToZh(point) {
    const m = {
        N: '北', NNE: '东北偏北', NE: '东北', ENE: '东北偏东', E: '东', ESE: '东南偏东', SE: '东南', SSE: '东南偏南',
        S: '南', SSW: '西南偏南', SW: '西南', WSW: '西南偏西', W: '西', WNW: '西北偏西', NW: '西北', NNW: '西北偏北'
    };
    return m[point] || point || '';
}
function kmhToLevel(kmh) {
    const v = Number(kmh) || 0;
    const t = [1, 6, 12, 20, 29, 39, 50, 62, 75, 89, 103, 118];
    let lv = 0;
    for (let i = 0; i < t.length; i++) { if (v >= t[i]) lv = i + 1; }
    return lv;
}
function aqiToZh(aqi) {
    if (aqi <= 50) return '优';
    if (aqi <= 100) return '良';
    if (aqi <= 150) return '轻度污染';
    if (aqi <= 200) return '中度污染';
    if (aqi <= 300) return '重度污染';
    return '严重污染';
}
function fmtAstro(t) {
    if (!t) return null;
    // "06:58 AM" -> "06:58"
    return String(t).replace(/\s*(AM|PM)$/i, '').trim();
}

async function loadWeather() {
    // 加载保存的城市
    const saved = await new Promise(r => chrome.storage.local.get(['meow_weather_city', 'meow_weather_cache'], r));
    if (saved.meow_weather_city) {
        currentWeatherCity = saved.meow_weather_city;
        if (weatherCityInput) weatherCityInput.value = currentWeatherCity;
    }

    // 检查缓存 (30分钟) 且城市相同
    if (saved.meow_weather_cache) {
        const { data, timestamp, city } = saved.meow_weather_cache;
        if (Date.now() - timestamp < 30 * 60 * 1000 && city === currentWeatherCity) {
            displayWeather(data);
            return;
        }
    }
    fetchWeather();
}

async function fetchWeather(forceCity) {
    const city = forceCity || currentWeatherCity;
    currentWeatherCity = city;
    showWeatherState('loading');
    try {
        // 1) wttr.in：城市解析 + 实时天气
        const j = await fetchWttr(city);
        const cur = j.current_condition[0];
        const area = (j.nearest_area && j.nearest_area[0]) || {};
        const lat = parseFloat(area.latitude);
        const lon = parseFloat(area.longitude);
        if (isNaN(lat) || isNaN(lon)) throw new Error('城市坐标解析失败');
        coordsCache[city] = { lat, lon };

        // 2) open-meteo：空气质量（失败不影响主流程）
        let aqi = null, aqiQuality = null;
        try {
            const aq = await fetchJSON(`${OPEN_METEO_AIR}?latitude=${lat}&longitude=${lon}&current=us_aqi&timezone=Asia%2FShanghai`, 10000);
            if (aq && aq.current && typeof aq.current.us_aqi === 'number') {
                aqi = Math.round(aq.current.us_aqi);
                aqiQuality = aqiToZh(aqi);
            }
        } catch (e) {
            console.warn('AQI fetch failed:', e);
        }

        const astro = (j.weather && j.weather[0] && j.weather[0].astronomy && j.weather[0].astronomy[0]) || {};
        const code = cur.weatherCode;

        const weatherData = {
            temp: cur.temp_C,
            desc: wwoZh(code),
            location: city,
            humidity: parseInt(cur.humidity, 10),
            feelsLike: cur.FeelsLikeC,
            wind: `${dir16ToZh(cur.winddir16Point)} ${cur.windspeedKmph}km/h`,
            aqi: aqi,
            aqiQuality: aqiQuality,
            icon: wwoEmoji(code),
            weatherIcon: (cur.weatherIconUrl && cur.weatherIconUrl[0] && cur.weatherIconUrl[0].value) || null,
            sunrise: fmtAstro(astro.sunrise),
            sunset: fmtAstro(astro.sunset),
            lifeIndices: []
        };

        // 缓存天气数据 (含城市)
        chrome.storage.local.set({
            'meow_weather_cache': { data: weatherData, timestamp: Date.now(), city: city },
            'meow_weather_city': city
        });

        displayWeather(weatherData);
    } catch (err) {
        console.error('Weather fetch error:', err);
        showWeatherState('error');
    }
}

function displayWeather(data) {
    if (weatherIcon) weatherIcon.textContent = data.icon || getWeatherIcon(data.desc);
    if (weatherTemp) weatherTemp.textContent = data.temp;
    if (weatherDesc) weatherDesc.textContent = data.desc;
    if (weatherLocation) { weatherLocation.textContent = data.location; weatherLocation.title = data.location; }

    // 渲染指数列表
    if (weatherLifeList) {
        // 选择几个关键指数显示
        const keyIndices = ['clothes', 'umbrella', 'ultraviolet', 'sports', 'carwash', 'cold'];
        const filtered = (data.lifeIndices || []).filter(i => keyIndices.includes(i.key));

        let html = '';

        // 1. 风力
        if (data.wind) {
            html += `<div class="weather-forecast-item">
                <span class="forecast-day">风力</span>
                <span class="forecast-icon" style="font-size:16px;">🍃</span>
                <span class="forecast-desc">${escapeHtml(data.wind)}</span>
                <div class="forecast-temps"></div>
            </div>`;
        }

        // 2. 湿度
        if (data.humidity || data.humidity === 0) {
            html += `<div class="weather-forecast-item">
                <span class="forecast-day">湿度</span>
                <span class="forecast-icon" style="font-size:16px;">💧</span>
                <span class="forecast-desc">${escapeHtml(data.humidity)}%</span>
                <div class="forecast-temps"></div>
            </div>`;
        }

        // 3. 空气质量
        if (data.aqi !== null && data.aqi !== undefined) {
            const aqiColor = data.aqi <= 50 ? '#10b981' : (data.aqi <= 100 ? '#f59e0b' : '#ef4444');
            html += `<div class="weather-forecast-item">
                <span class="forecast-day">空气质量</span>
                <span class="forecast-icon" style="font-size:16px;">🌬️</span>
                <span class="forecast-desc">AQI ${escapeHtml(data.aqi)} · ${escapeHtml(data.aqiQuality)}</span>
                <div class="forecast-temps"><span style="color:${aqiColor};font-weight:600;">${escapeHtml(data.aqiQuality)}</span></div>
            </div>`;
        }

        // 生活指数
        const iconMap = { clothes: '👔', umbrella: '☂️', ultraviolet: '☀️', sports: '🏃', carwash: '🚗', cold: '🤧' };
        filtered.forEach(idx => {
            html += `<div class="weather-forecast-item">
                <span class="forecast-day">${escapeHtml(idx.name)}</span>
                <span class="forecast-icon" style="font-size:16px;">${iconMap[idx.key] || '📋'}</span>
                <span class="forecast-desc" title="${escapeHtml(idx.description)}">${escapeHtml(idx.level)}</span>
                <div class="forecast-temps"></div>
            </div>`;
        });

        weatherLifeList.innerHTML = html;
    }

    showWeatherState('content');
}

function showWeatherState(state) {
    if (weatherLoading) weatherLoading.classList.add('hidden');
    if (weatherContent) weatherContent.classList.add('hidden');
    if (weatherError) weatherError.classList.add('hidden');
    if (state === 'loading' && weatherLoading) weatherLoading.classList.remove('hidden');
    else if (state === 'content' && weatherContent) weatherContent.classList.remove('hidden');
    else if (state === 'error' && weatherError) weatherError.classList.remove('hidden');
}

const weatherSubtabs = document.querySelectorAll('.weather-subtab');
const weatherViewRealtime = document.getElementById('weather-view-realtime');
const weatherViewForecast = document.getElementById('weather-view-forecast');
const weatherFutureList = document.getElementById('weather-future-list');

// 切换天气子标签
weatherSubtabs.forEach(tab => {
    tab.addEventListener('click', () => {
        const target = tab.dataset.subtab;

        // 更新标签状态
        weatherSubtabs.forEach(t => t.classList.remove('active'));
        tab.classList.add('active');

        // 切换视图
        if (target === 'realtime') {
            weatherViewRealtime.classList.remove('hidden');
            weatherViewForecast.classList.add('hidden');
        } else {
            weatherViewRealtime.classList.add('hidden');
            weatherViewForecast.classList.remove('hidden');
            loadForecast();
        }
    });
});

async function loadForecast() {
    // 检查是否有缓存的预报数据（简单处理：如果已有内容则不再请求，除非显式刷新）
    // 这里我们每次点击都检查一下是否为空，或者可以加一个时间戳缓存机制
    // 为了简单起见，如果列表为空则请求
    if (weatherFutureList.children.length <= 1) { // 只有loading元素
        fetchForecast();
    }
}

async function fetchForecast() {
    const city = currentWeatherCity;
    try {
        // 显示加载中
        weatherFutureList.innerHTML = `
            <div class="weather-loading-local" style="text-align:center; padding:20px; color:#6b7280;">
                <span class="material-icons spin" style="font-size:20px; vertical-align:middle;">autorenew</span> 加载中...
            </div>`;

        // 解析城市坐标（优先用实时天气已解析的结果）
        let coords = coordsCache[city];
        if (!coords) {
            const j = await fetchWttr(city);
            const area = (j.nearest_area && j.nearest_area[0]) || {};
            const lat = parseFloat(area.latitude);
            const lon = parseFloat(area.longitude);
            if (isNaN(lat) || isNaN(lon)) throw new Error('城市坐标解析失败');
            coords = { lat, lon };
            coordsCache[city] = coords;
        }

        // open-meteo：未来 7 天预报
        const url = `${OPEN_METEO_FORECAST}?latitude=${coords.lat}&longitude=${coords.lon}` +
            `&daily=weather_code,temperature_2m_max,temperature_2m_min,wind_speed_10m_max,wind_direction_10m_dominant` +
            `&timezone=Asia%2FShanghai&forecast_days=7`;
        const fc = await fetchJSON(url, 12000);
        if (!fc || !fc.daily || !fc.daily.time) throw new Error('预报无数据');

        const d = fc.daily;
        const daily = d.time.map((t, i) => ({
            date: t,
            day_condition: wmoZh(d.weather_code[i]),
            day_weather_icon: wmoEmoji(d.weather_code[i]),
            day_wind_direction: degToZh(d.wind_direction_10m_dominant[i]),
            day_wind_power: kmhToLevel(d.wind_speed_10m_max[i]),
            min_temperature: Math.round(d.temperature_2m_min[i]),
            max_temperature: Math.round(d.temperature_2m_max[i])
        }));

        displayForecast(daily);
    } catch (err) {
        console.error('Forecast fetch error:', err);
        weatherFutureList.innerHTML = `
            <div style="text-align:center; padding:20px; color:#ef4444; font-size:13px;">
                <span class="material-icons" style="font-size:20px; vertical-align:middle;">error_outline</span> 获取预报失败
                <div style="margin-top:8px;"><button class="weather-retry">重试</button></div>
            </div>`;
        const retryBtn = weatherFutureList.querySelector('.weather-retry');
        if (retryBtn) retryBtn.addEventListener('click', fetchForecast);
    }
}

function displayForecast(daily) {
    if (!daily || daily.length === 0) return;

    // 过滤掉今天之前的过期数据
    const now = new Date();
    const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const filtered = daily.filter(day => day.date >= todayStr);
    if (filtered.length === 0) return;

    let html = '';

    const tmr = new Date(now);
    tmr.setDate(tmr.getDate() + 1);
    const tomorrowStr = `${tmr.getFullYear()}-${String(tmr.getMonth() + 1).padStart(2, '0')}-${String(tmr.getDate()).padStart(2, '0')}`;

    const weekMap = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

    filtered.forEach((day, index) => {
        const dateObj = new Date(day.date);
        let dayName = weekMap[dateObj.getDay()];

        if (day.date === todayStr) dayName = '今天';
        else if (day.date === tomorrowStr) dayName = '明天';

        const dateStr = day.date.substring(5).replace('-', '/'); // MM/DD

        html += `
            <div class="weather-future-item">
                <div class="future-date">
                    <span class="future-day">${dayName}</span>
                    <span class="future-date-text">${dateStr}</span>
                </div>
                <div class="future-icon">
                    <span style="font-size:24px; line-height:1;">${day.day_weather_icon}</span>
                </div>
                <div class="future-cond">
                    ${escapeHtml(day.day_condition)}
                    <div style="font-size:11px; color:#9ca3af;">${escapeHtml(day.day_wind_direction)} ${escapeHtml(day.day_wind_power)}级</div>
                </div>
                <div class="future-temp-range">
                    <span class="forecast-low">${escapeHtml(day.min_temperature)}°</span>
                    <span style="color:#9ca3af;">/</span>
                    <span class="forecast-high">${escapeHtml(day.max_temperature)}°</span>
                </div>
            </div>
        `;
    });

    weatherFutureList.innerHTML = html;
}

if (weatherRefreshBtn) weatherRefreshBtn.addEventListener('click', async () => {
    await fetchWeather(); // 刷新实时天气
    // 如果当前在预报标签页，也刷新预报
    const activeTab = document.querySelector('.weather-subtab.active');
    if (activeTab && activeTab.dataset.subtab === 'forecast') {
        fetchForecast();
    }
});
if (weatherRetryBtn) weatherRetryBtn.addEventListener('click', () => fetchWeather());

// 城市搜索功能
if (weatherCitySearchBtn) {
    weatherCitySearchBtn.addEventListener('click', async () => {
        const city = weatherCityInput.value.trim();
        if (city) {
            weatherFutureList.innerHTML = ''; // 清空预报缓存
            await fetchWeather(city); // 这会更新全局 currentWeatherCity
            // 切换回实时天气视图，或者刷新当前视图
            const activeTab = document.querySelector('.weather-subtab.active');
            if (activeTab && activeTab.dataset.subtab === 'forecast') {
                fetchForecast();
            }
        }
    });
}
if (weatherCityInput) {
    weatherCityInput.addEventListener('keypress', async (e) => {
        if (e.key === 'Enter') {
            const city = weatherCityInput.value.trim();
            if (city) {
                weatherFutureList.innerHTML = '';
                await fetchWeather(city);
                const activeTab = document.querySelector('.weather-subtab.active');
                if (activeTab && activeTab.dataset.subtab === 'forecast') fetchForecast();
            }
        }
    });
}

const checkAndHighlightTabs = (dateKey) => {
    chrome.storage.sync.get([dateKey, `fin_${dateKey}`, 'meow_pre_expenses', 'countdowns_config', 'habits_config', 'alarms_config', `smoking_records_${dateKey}`], (items) => {
        const todoBtn = document.querySelector('.tab-btn[data-tab="todo"]');
        if (todoBtn) {
            const hasTodo = items[dateKey] && items[dateKey].length > 0;
            if (hasTodo) todoBtn.classList.add('has-data');
            else todoBtn.classList.remove('has-data');
        }
        const finBtn = document.querySelector('.tab-btn[data-tab="finance"]');
        if (finBtn) {
            const hasFin = items[`fin_${dateKey}`] && items[`fin_${dateKey}`].length > 0;
            if (hasFin) finBtn.classList.add('has-data');
            else finBtn.classList.remove('has-data');
        }

        // 财务规划：有未完成的预支出项时显示红点
        const peBtn = document.querySelector('.tab-btn[data-tab="pre-expenses"]');
        if (peBtn) {
            const peList = items['meow_pre_expenses'] || [];
            const hasUncompletedPe = peList.some(item => !item.completed);
            if (hasUncompletedPe) peBtn.classList.add('has-data');
            else peBtn.classList.remove('has-data');
        }

        // 倒数日：有未到期的倒数日时显示红点
        const cdBtn = document.querySelector('.tab-btn[data-tab="countdowns"]');
        if (cdBtn) {
            const cdList = items['countdowns_config'] || [];
            const today = new Date(); today.setHours(0, 0, 0, 0);
            const hasUpcoming = cdList.some(cd => {
                const [year, month, day] = cd.date.split('-').map(Number);
                const targetDate = new Date(year, month - 1, day);
                return targetDate >= today;
            });
            if (hasUpcoming) cdBtn.classList.add('has-data');
            else cdBtn.classList.remove('has-data');
        }

        // 习惯打卡：有习惯配置时显示红点
        const habitsBtn = document.querySelector('.tab-btn[data-tab="habits"]');
        if (habitsBtn) {
            const habitsList = items['habits_config'] || [];
            if (habitsList.length > 0) habitsBtn.classList.add('has-data');
            else habitsBtn.classList.remove('has-data');
        }

        // 闹钟提醒：有闹钟配置时显示红点
        const alarmsBtn = document.querySelector('.tab-btn[data-tab="alarms"]');
        if (alarmsBtn) {
            const alarmsList = items['alarms_config'] || [];
            if (alarmsList.length > 0) alarmsBtn.classList.add('has-data');
            else alarmsBtn.classList.remove('has-data');
        }

        // 戒烟规划：有戒烟记录时显示红点
        const smokingBtn = document.querySelector('.tab-btn[data-tab="smoking"]');
        if (smokingBtn) {
            const records = items[`smoking_records_${dateKey}`] || [];
            if (records.length > 0) smokingBtn.classList.add('has-data');
            else smokingBtn.classList.remove('has-data');
        }
    });
};
