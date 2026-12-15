"use strict";

type Settings = {
    repeatOne: boolean,
    shuffle: boolean,
    volume: number,
    playRate: number,
    preservePitch: boolean,
};

declare function backendRequest(url: string, body?: string): Promise<string>;
declare function loadSettings(): Promise<any>;
declare function saveSettings(settings: any): Promise<void>;
declare function showItemInFolder(p: string): Promise<void>;
declare function copyToClipboard(s: string): Promise<void>;

function dateToInt(date: Date) {
    // .valueOf is in milliseconds, but only stored as integer seconds in library
    return Math.floor(date.valueOf() / 1000) + 2082844800;
}

function intToDate(i: number) {
    return new Date((i - 2082844800) * 1000);
}

type AlbumMeta = { name: string, artist: string };
type ArtistMeta = { name: string };
type TrackMeta = {
    name: string,
    album: string,
    artist: string,
    plays_skips: {
        date_last_played: number,
        play_count: number,
        true_play_count: number,
        date_first_played: number,
        date_last_skipped: number,
        skip_count: number,
        true_skip_count: number,
    },
    url: string,
};
type PlaylistMeta = { name: string };

// https://stackoverflow.com/questions/41980195/recursive-partialt-in-typescript
type RecursivePartial<T> = {
    [P in keyof T]?:
    T[P] extends (infer U)[] ? RecursivePartial<U>[] :
    T[P] extends object | undefined ? RecursivePartial<T[P]> :
    T[P];
};

// backend does not use the scheme part of the URL for anything
const request = {
    albumList: async function () {
        return (await backendRequest("//albumList")).split(" ");
    },
    artistList: async function () {
        return (await backendRequest("//artistList")).split(" ");
    },
    trackList: async function () {
        return (await backendRequest("//trackList")).split(" ");
    },
    playlistList: async function () {
        return (await backendRequest("//playlistList")).split(" ");
    },
    albumMeta: async function (albumID: string): Promise<AlbumMeta> {
        return JSON.parse(await backendRequest(`//albumMeta/${albumID}`));
    },
    artistMeta: async function (artistID: string): Promise<ArtistMeta> {
        return JSON.parse(await backendRequest(`//artistMeta/${artistID}`));
    },
    trackMeta: async function (trackID: string): Promise<TrackMeta> {
        return JSON.parse(await backendRequest(`//trackMeta/${trackID}`));
    },
    playlistMeta: async function (playlistID: string): Promise<PlaylistMeta> {
        return JSON.parse(await backendRequest(`//playlistMeta/${playlistID}`));
    },
    albumItems: async function (albumID: string) {
        return (await backendRequest(`//albumItems/${albumID}`)).split(" ");
    },
    playlistItems: async function (playlistID: string) {
        return (await backendRequest(`//playlistItems/${playlistID}`)).split(" ");
    },
    albumUpdate: async function (albumID: string, data: RecursivePartial<AlbumMeta>) {
        await backendRequest(`//albumUpdate/${albumID}`, JSON.stringify(data));
    },
    artistUpdate: async function (artistID: string, data: RecursivePartial<ArtistMeta>) {
        await backendRequest(`//artistUpdate/${artistID}`, JSON.stringify(data));
    },
    trackUpdate: async function (trackID: string, data: RecursivePartial<TrackMeta>) {
        await backendRequest(`//trackUpdate/${trackID}`, JSON.stringify(data));
    },
    playlistUpdate: async function (playlistID: string, data: RecursivePartial<PlaylistMeta>) {
        await backendRequest(`//playlistUpdate/${playlistID}`, JSON.stringify(data));
    },
    artworkData: async function (artworkID: string) {
        return await backendRequest(`//artworkData/${artworkID}`);
    },
};

// const customSrc = {
//     trackFile: (trackID: string) => `app://trackFile/${trackID}`,
//     artwork: (artworkID: string) => `app://artwork/${artworkID}`,
// };
const customSrc = {
    trackFile: async function (trackID: string) {
        return await backendRequest(`//trackFile/${trackID}`);
    },
    artwork: async function (artworkID: string) {
        return await backendRequest(`//artwork/${artworkID}`);
    },
};

// player

const currentTrackArtwork = document.getElementById("currentTrackImage") as HTMLImageElement;
const currentTrackNameText = document.getElementById("currentTrackNameText") as HTMLSpanElement;
const currentTrackArtistText = document.getElementById("currentTrackArtistText") as HTMLSpanElement;
const currentTrackAlbumText = document.getElementById("currentTrackAlbumText") as HTMLSpanElement;

const currentAudio = document.getElementById("currentAudio") as HTMLAudioElement;

const playTimeSlider = document.getElementById("playTimeSlider") as HTMLInputElement;
const playTimeText = document.getElementById("playTimeText") as HTMLSpanElement;

const skipPreviousButton = document.getElementById("skipPreviousButton") as HTMLButtonElement;
const playPauseButton = document.getElementById("playPauseButton") as HTMLButtonElement;
const skipNextButton = document.getElementById("skipNextButton") as HTMLButtonElement;
const repeatButton = document.getElementById("repeatButton") as HTMLButtonElement;
const shuffleButton = document.getElementById("shuffleButton") as HTMLButtonElement;

const volumeSlider = document.getElementById("volumeSlider") as HTMLInputElement;
const volumeText = document.getElementById("volumeText") as HTMLSpanElement;

const playRateSlider = document.getElementById("playRateSlider") as HTMLInputElement;
const playRateText = document.getElementById("playRateText") as HTMLSpanElement;
const preservePitchCheckbox = document.getElementById("preservePitchCheckbox") as HTMLInputElement;

const historyTabButton = document.getElementById("historyTabButton") as HTMLButtonElement;
const queueTabButton = document.getElementById("queueTabButton") as HTMLButtonElement;

const trackHistoryList = document.getElementById("trackHistoryList") as HTMLUListElement;
const trackQueueList = document.getElementById("trackQueueList") as HTMLUListElement;

/** Maximum length of trackHistory to keep. Actually, I store a count as well as the ID so that repeating the same song many times doesn't fill up the history. */
const MAX_HISTORY = 50;
const trackHistory: [string, number][] = [];

/** `null` if nothing is playing */
let trackNowPlaying: string | null = null;

/** Current album or playlist -- all tracks in order */
let trackSourceList: string[] = [];
/** Used to sample from when shuffling, hence "population" as in random sampling terminology */
let trackSourceListShufflePopulation: string[] = [];
/** Position in `trackSourceList` to pull next for `trackQueue`. Can't directly use `trackSourceList` in case the user wants to manually add tracks to play next. */
let trackSourceListNext = 0;

/** Maximum length of `trackQueue` to remember before `trackIndex`. Can be larger because it's not shown anywhere on the GUI. */
const MAX_BACKWARDS_QUEUE = 100;
/** Maximum length of `trackQueue` to calculate and display in advance, not including elements before `trackIndex`. (The user may manually add more tracks up next than this and they won't be actively discarded. The forward queue can also grow by skipping backwards a lot.) */
const MAX_FORWARD_QUEUE = 20;
/**
 * Before `trackIndex`: tracks that will play when skipping backwards
 *
 * At `trackIndex`: playing now
 *
 * After `trackIndex`: up next
 *
 * Note that skipping backwards does not use the play history -- for example, when starting playback in the middle of a list that is not shuffled. Also, tracks may be added by the user to play next, so they may not necessarily be part of the `trackSourceList`.
 * */
let trackQueue: string[] = [];
let trackIndex = 0;

let settings: Settings;
(async () => {
    settings = await loadSettings();
    // do not bother to save on initial load
    setRepeatOne(settings.repeatOne ?? false, false);
    setShuffle(settings.shuffle ?? false, false);
    setVolume(settings.volume ?? 1.0, false, true);
    setPlayRate(settings.playRate ?? 1.0, false, true);
    setPreservePitch(settings.preservePitch ?? false, false, true);
})();

function trackOneLineDescription({ name, album, artist }: { name: string, album: string, artist: string }): string {
    return `${name}${album ? ` from ${album}` : ""}${artist ? ` by ${artist}` : ""}`;
}

async function addTrackHistory(trackID: string) {
    if (!trackID) {
        return;
    }

    if (trackHistory.length > 0 && trackHistory[trackHistory.length - 1][0] === trackID) {
        // same track, increment count
        trackHistory[trackHistory.length - 1][1]++;
        const historyRepeatCount = trackHistory[trackHistory.length - 1][1];
        const li = trackHistoryList.children[trackHistoryList.children.length - 1] as HTMLLIElement;
        if (li.innerText.match(/ \(x\d+\)$/)) {
            li.innerText = li.innerText.replace(/ \(x\d+\)$/, ` (x${historyRepeatCount})`);
        } else {
            li.innerText += ` (x${historyRepeatCount})`;
        }
    } else {
        trackHistory.push([trackID, 1]);
        const li = trackHistoryList.appendChild(document.createElement("li"));
        const trackMeta = await request.trackMeta(trackID);
        li.innerText = trackOneLineDescription(trackMeta);
        // start playing the track clicked but continue the same queue after
        li.addEventListener("click", ev => {
            trackIndex++;
            trackQueue.splice(trackIndex, 0, trackID);
            switchTrack(trackQueue[trackIndex] as string);
        });
    }

    if (trackHistory.length > MAX_HISTORY) {
        trackHistory.splice(0, 1);
        if (trackHistoryList.firstElementChild) {
            trackHistoryList.removeChild(trackHistoryList.firstElementChild);
        }
    }
}

async function refillTrackQueue() {
    async function pushQueue(trackID: string) {
        if (!trackID) {
            return;
        }

        trackQueue.push(trackID);

        const li = trackQueueList.appendChild(document.createElement("li"));
        const trackMeta = await request.trackMeta(trackID);
        li.innerText = trackOneLineDescription(trackMeta);
        // jump ahead to the item that was clicked
        li.addEventListener("click", ev => {
            while (trackQueueList.firstElementChild && trackQueueList.firstElementChild !== li) {
                trackIndex++;
                trackQueueList.removeChild(trackQueueList.firstElementChild);
            }
            trackIndex++;
            trackQueueList.removeChild(li);
            switchTrack(trackQueue[trackIndex] as string);
        });
    }

    if (trackSourceList.length > 0) { // may be false while the program is starting up
        if (settings.shuffle) {
            // random sample without replacement until empty
            while (trackQueue.length - (trackIndex + 1) < MAX_FORWARD_QUEUE) {
                if (trackSourceListShufflePopulation.length === 0) {
                    // refill
                    trackSourceListShufflePopulation = [...trackSourceList];
                }
                const i = Math.floor(Math.random() * trackSourceListShufflePopulation.length);
                await pushQueue(trackSourceListShufflePopulation.splice(i, 1)[0]);
            }
        } else {
            while (trackQueue.length - (trackIndex + 1) < MAX_FORWARD_QUEUE) {
                if (trackSourceListNext >= trackSourceList.length) {
                    trackSourceListNext = 0;
                }
                await pushQueue(trackSourceList[trackSourceListNext]);
                trackSourceListNext++;
            }
        }
    }
}

historyTabButton.addEventListener("click", ev => {
    historyTabButton.classList.add("buttonPressed");
    queueTabButton.classList.remove("buttonPressed");
    trackHistoryList.style.display = "block";
    trackQueueList.style.display = "none";
});

queueTabButton.addEventListener("click", ev => {
    queueTabButton.classList.add("buttonPressed");
    historyTabButton.classList.remove("buttonPressed");
    trackQueueList.style.display = "block";
    trackHistoryList.style.display = "none";
});

async function incrementPlays(trackID: string) {
    const { plays_skips } = await request.trackMeta(trackID);

    const now = dateToInt(new Date());

    const update: RecursivePartial<TrackMeta> = {
        plays_skips: {
            date_last_played: now,
            play_count: plays_skips.play_count + 1,
            true_play_count: plays_skips.true_play_count + 1,
        }
    };

    if (plays_skips.date_first_played === 0) {
        // @ts-ignore
        update.plays_skips.date_first_played = now;
        console.log(`first play ${now}`);
    }

    await request.trackUpdate(trackID, update);

    // @ts-ignore
    console.log(`${trackID} incremented plays to ${update.plays_skips.play_count} (true ${update.plays_skips.true_play_count}), last played ${update.plays_skips.date_last_played}`);
}

async function incrementSkips(trackID: string) {
    const { plays_skips } = await request.trackMeta(trackID);

    const now = dateToInt(new Date());

    const update: RecursivePartial<TrackMeta> = {
        plays_skips: {
            date_last_skipped: now,
            skip_count: plays_skips.skip_count + 1,
            true_skip_count: plays_skips.true_skip_count + 1,
        }
    };

    await request.trackUpdate(trackID, update);

    // @ts-ignore
    console.log(`${trackID} incremented skips to ${update.plays_skips.skip_count} (true ${update.plays_skips.true_skip_count}), last skipped ${update.plays_skips.date_last_skipped}`);
}

function mediaMetadata() {
    if (navigator.mediaSession && !navigator.mediaSession.metadata) {
        navigator.mediaSession.metadata = new MediaMetadata();
    }
    return navigator.mediaSession?.metadata;
}

function setTrackNameText(t: string) {
    currentTrackNameText.innerText = t;
    const mm = mediaMetadata();
    if (mm) {
        mm.title = t;
    }
}

function setArtistText(t: string) {
    currentTrackArtistText.innerText = t;
    const mm = mediaMetadata();
    if (mm) {
        mm.artist = t;
    }
}

function setAlbumText(t: string) {
    currentTrackAlbumText.innerText = t;
    const mm = mediaMetadata();
    if (mm) {
        mm.album = t;
    }
}

async function setArtworkSource(id: string) {
    currentTrackArtwork.src = await customSrc.artwork(id);
    const mm = mediaMetadata();
    if (mm) {
        // "MediaImage src can only be of http/https/data/blob scheme"
        mm.artwork = [{ src: "data:image;base64," + await request.artworkData(id) }];
    }
}


async function switchTrack(trackID: string | null) {
    if (!trackID) {
        // e.g. undefined for out-of-bounds index, i.e. empty track queue, reaching the end, or skipping backwards beyond the start
        currentAudio.src = "";
        // this should load the default image
        await setArtworkSource("00");
        setTrackNameText("...");
        setArtistText("...");
        setAlbumText("...");
        return;
    }

    if (trackNowPlaying) {
        await addTrackHistory(trackNowPlaying);

        const playFraction = currentAudio.currentTime / currentAudio.duration;

        if (playFraction <= 0.2) {
            // count a skip
            await incrementSkips(trackNowPlaying);
        } else if (playFraction >= 0.8) {
            // count a play
            await incrementPlays(trackNowPlaying);
        }

    }

    const wasPaused = currentAudio.paused;

    trackNowPlaying = trackID;

    if (trackIndex > MAX_BACKWARDS_QUEUE) {
        trackQueue.splice(0, trackIndex - MAX_BACKWARDS_QUEUE);
        trackIndex = MAX_BACKWARDS_QUEUE;
        // no effect on the display since only removing ones already not shown
    }

    currentAudio.src = await customSrc.trackFile(trackID);
    currentAudio.playbackRate = Number(playRateSlider.value); // this isn't remembered automatically (unlike volume)
    if (!wasPaused) {
        // seems necessary to repeat the same track
        // which can be either repeat one, or on list repeat when it happens to draw the last played song again as the first in the repeat
        currentAudio.play();
    }

    await setArtworkSource(trackID);

    const { name, album, artist } = await request.trackMeta(trackID);

    setTrackNameText(name || "(no name)");
    setArtistText(artist || "(no artist)");
    setAlbumText(album || "(no album)");

    await refillTrackQueue();
}

currentAudio.addEventListener("error", async e => {
    if (currentAudio.src) { // do not show this when setting to ""
        // let url;
        // if (trackNowPlaying) {
        //     url = (await request.trackMeta(trackNowPlaying)).url;
        // }
        // no useful information in event to show
        // alert(`Error occurred loading track:\n${currentAudio.src}. Does the file exist${url ? " at " + url : ""}?`);
        const path = decodeURI(currentAudio.src);
        if (confirm(`Error occurred loading track:\n${path}. Does the file exist? Click OK to open the containing folder and copy the file's expected name to the clipboard, or cancel to skip to the next song.`)) {
            showItemInFolder(path.replace(/^file:\/\//, ""));
            copyToClipboard(path.substring(path.lastIndexOf("/") + 1));
            if (confirm("Click OK again to attempt reloading the file after you've fixed it, or cancel to skip to the next song.")) {
                currentAudio.src = currentAudio.src;
            } else {
                nextTrack();
            }
        } else {
            nextTrack();
        }
    }
});

async function initializeShuffledQueue(currentTrackID: string | null) {
    // discard track queue except for the current track if any
    // e.g. null for starting playback from the list of playlists/albums, non-null for enabling shuffle while already playing
    trackQueue = [];
    if (currentTrackID) {
        trackQueue.push(currentTrackID);
        trackIndex = 0;
    } else {
        trackIndex = -1;
    }

    // reset the sample
    trackSourceListShufflePopulation = [...trackSourceList];
    // except discard one copy of the current song if any
    if (currentTrackID) {
        const i = trackSourceListShufflePopulation.findIndex(t => t === currentTrackID);
        if (i > 0) {
            trackSourceListShufflePopulation.splice(i, 1);
        }
    }

    trackQueueList.replaceChildren();
    await refillTrackQueue();
}

function enableShuffle(save = true) {
    settings.shuffle = true;

    shuffleButton.classList.add("buttonPressed");

    initializeShuffledQueue(trackQueue[trackIndex] as string);

    if (save) {
        saveSettings(settings);
    }
}

async function initializeUnshuffledQueue(currentTrackID: string) {
    // locate first occurrence of the current track in the source list
    let startIndex = trackSourceList.findIndex(t => t === currentTrackID);
    if (startIndex === -1) {
        startIndex = 0; // failsafe in case e.g. the song was removed from the playlist
    }

    trackQueue = trackSourceList.slice(startIndex - MAX_BACKWARDS_QUEUE, startIndex); // fill in backwards queue

    trackQueueList.replaceChildren();

    // now playing
    trackIndex = trackQueue.length;
    trackQueue.push(currentTrackID);

    // fill in forwards queue
    trackSourceListNext = startIndex + 1;
    await refillTrackQueue();
}

function disableShuffle(save = true) {
    settings.shuffle = false;

    shuffleButton.classList.remove("buttonPressed");

    initializeUnshuffledQueue(trackQueue[trackIndex] as string);

    if (save) {
        saveSettings(settings);
    }
}

function toggleShuffle(save = true) {
    if (settings.shuffle) {
        disableShuffle(save);
    } else {
        enableShuffle(save);
    }
}

function setShuffle(s: boolean, save = true) {
    if (s) {
        enableShuffle(save);
    } else {
        disableShuffle(save);
    }
}

function switchTrackSourceList(newTrackSourceList: string[], startIndex = 0) {
    trackSourceList = newTrackSourceList.filter(i => i); // remove empty strings from splitting e.g. "".split(" ") -> [""]

    if (settings.shuffle) {
        initializeShuffledQueue(null);
        nextTrack();
    } else {
        initializeUnshuffledQueue(trackSourceList[startIndex]);
        switchTrack(trackQueue[trackIndex] as string);
    }
}

async function previousTrack() {
    if (trackQueue[trackIndex]) {
        // put the track that was playing back onto the displayed queue
        const li = trackQueueList.insertBefore(document.createElement("li"), trackQueueList.firstElementChild);
        const trackMeta = await request.trackMeta(trackQueue[trackIndex] as string);
        li.innerText = trackOneLineDescription(trackMeta);
    }
    trackIndex--;
    // clamp to -1, *not* to 0, so that skipping backwards at the start of the queue stops playback (which is how the official program does it, and also this is just less confusing than refusing to go backwards, although another alternative would be to disable the button; but see nextTrack)
    if (trackIndex < -1) {
        trackIndex = -1;
    }
    switchTrack(trackQueue[trackIndex] as string);
}

function nextTrack() {
    // likewise with previousTrack, except that falling off the end in this direction can be caused by regular playback reaching the end of the queue, and in that case it makes more sense to just stop playing
    trackIndex++;
    if (trackIndex >= trackQueue.length) {
        trackIndex = trackQueue.length;
    } else {
        // remove from displayed queue
        if (trackQueueList.firstElementChild) {
            trackQueueList.removeChild(trackQueueList.firstElementChild);
        }
    }

    switchTrack(trackQueue[trackIndex] as string);
}

shuffleButton.addEventListener("click", ev => toggleShuffle());


function disableRepeatOne(save = true) {
    settings.repeatOne = false;
    repeatButton.classList.remove("buttonPressed");

    if (save) {
        saveSettings(settings);
    }
}

function enableRepeatOne(save = true) {
    settings.repeatOne = true;
    repeatButton.classList.add("buttonPressed");

    if (save) {
        saveSettings(settings);
    }
}

function toggleRepeatOne(save = true) {
    if (settings.repeatOne) {
        disableRepeatOne(save);
    } else {
        enableRepeatOne(save);
    }
}

function setRepeatOne(r: boolean, save = true) {
    if (r) {
        enableRepeatOne(save);
    } else {
        disableRepeatOne(save);
    }
}

repeatButton.addEventListener("click", async ev => toggleRepeatOne());

const SECONDS_FORMAT = Intl.NumberFormat(undefined, {
    minimumIntegerDigits: 2
});

function setPlayTimeText(currentTime: number, duration: number) {
    if (isNaN(duration)) {
        // without this briefly shows NaN / NaN every time the audio switches
        return;
    }

    let currentSeconds = currentTime % 60;
    const currentMinutes = (currentTime - currentSeconds) / 60;
    currentSeconds = Math.floor(currentSeconds);

    let durationSeconds = duration % 60;
    const durationMinutes = (duration - durationSeconds) / 60;
    durationSeconds = Math.floor(durationSeconds);

    playTimeText.innerText = `${currentMinutes}:${SECONDS_FORMAT.format(currentSeconds)} / ${durationMinutes}:${SECONDS_FORMAT.format(durationSeconds)}`;
}

function setMediaSessionPositionState() {
    if (
        navigator.mediaSession
        // setPositionState produces TypeError if these are NaN, suppress these useless errors in the console
        && !isNaN(currentAudio.duration)
        && !isNaN(currentAudio.currentTime)
    ) {
        navigator.mediaSession.setPositionState({
            duration: currentAudio.duration,
            position: currentAudio.currentTime,
            playbackRate: currentAudio.playbackRate,
        });
    }
}

currentAudio.addEventListener("timeupdate", ev => {
    setPlayTimeText(currentAudio.currentTime, currentAudio.duration);
    playTimeSlider.value = `${currentAudio.currentTime}`;
    setMediaSessionPositionState();
});

let inputtingOnPlayTimeSlider = false;
let audioWasPausedBeforeSeek = false;

playTimeSlider.addEventListener("input", ev => {
    if (!inputtingOnPlayTimeSlider) {
        // otherwise gets input many times quickly almost guaranteeing that audioWasPausedBeforeSeek will be set to true
        audioWasPausedBeforeSeek = currentAudio.paused;
        inputtingOnPlayTimeSlider = true;
    }
    currentAudio.pause(); // halt playback while seeking, and so the audio playback doesn't compete to set the play time text
    setPlayTimeText(Number(playTimeSlider.value), currentAudio.duration);
});

playTimeSlider.addEventListener("change", ev => {
    inputtingOnPlayTimeSlider = false;
    currentAudio.currentTime = Number(playTimeSlider.value);
    if (!audioWasPausedBeforeSeek) {
        currentAudio.play(); // resume if was playing before
    }
});

function seek(seconds: number) {
    let t = currentAudio.currentTime;
    t += seconds;
    if (t < 0) {
        t = 0;
    } else if (t >= currentAudio.duration) {
        t = currentAudio.duration;
    }
    currentAudio.currentTime = t;
}

if (navigator.mediaSession) {
    navigator.mediaSession.setActionHandler("seekbackward", ({ seekOffset }) => seek(- (seekOffset ?? 5)));
    navigator.mediaSession.setActionHandler("seekforward", ({ seekOffset }) => seek(seekOffset ?? 5));
    navigator.mediaSession.setActionHandler("seekto", ({ seekTime }) => {
        if (seekTime) {
            currentAudio.currentTime = seekTime;
        }
    });
}

currentAudio.addEventListener("durationchange", ev => {
    playTimeSlider.max = `${currentAudio.duration}`;
    setMediaSessionPositionState();
});

skipPreviousButton.addEventListener("click", ev => previousTrack());

skipNextButton.addEventListener("click", ev => nextTrack());

if (navigator.mediaSession) {
    navigator.mediaSession.setActionHandler("previoustrack", previousTrack);
    navigator.mediaSession.setActionHandler("nexttrack", nextTrack);
}

currentAudio.addEventListener("ended", ev => {
    if (settings.repeatOne) {
        switchTrack(trackNowPlaying);
    } else {
        nextTrack();
    }
});

function togglePlaying() {
    if (currentAudio.paused) {
        currentAudio.play();
    } else {
        currentAudio.pause();
    }
}

playPauseButton.addEventListener("click", togglePlaying);

if (navigator.mediaSession) {
    navigator.mediaSession.setActionHandler("pause", () => currentAudio.pause());
    navigator.mediaSession.setActionHandler("play", () => currentAudio.play());
}

const MIN_VOLUME = 0.005;
const EXP_FACTOR = Math.log(1 / MIN_VOLUME);

function setVolume(volume: number, save = true, updateGUI = false) {
    settings.volume = volume;
    // account for logarithmic human hearing
    // with of course exception for 0% volume since the below formula cannot ever result in 0 (although I'm not sure why anyone would ever use 0% volume)
    // map 0% to MIN_VOLUME (cannot be 0) and 100% to 1.0
    // when volume = 0%, Math.exp(0) = 1 hence multiplication by MIN_VOLUME
    // when volume = 100%, want 1 = MIN_VOLUME * exp(EXP_FACTOR * volume)
    // 1/MIN_VOLUME = exp(EXP_FACTOR * 1)
    // ln(1/MIN_VOLUME) = EXP_FACTOR
    if (volume === 0) {
        currentAudio.volume = 0;
    } else {
        currentAudio.volume = MIN_VOLUME * Math.exp(EXP_FACTOR * volume);
    }
    if (updateGUI) {
        volumeSlider.value = `${volume * 100}`;
    }
    volumeText.innerText = `${volumeSlider.value}% volume`;

    if (save) {
        saveSettings(settings);
    }
}

volumeSlider.addEventListener("input", ev => setVolume(Number(volumeSlider.value) / 100));

let ctrlDown = false; // or "meta" key which is either Windows key or Mac command key (wanted to support the latter so why not allow the former as well?)
// let shiftDown = false;

function upDownArrows(sign: number) {
    if (ctrlDown) {
        setPlayRate(Number(playRateSlider.value) + sign * Number(playRateSlider.step), true, true);
    } else {
        setVolume((Number(volumeSlider.value) + sign * Number(volumeSlider.step)) / 100, true, true);
    }
}

function leftRightArrows(sign: number) {
    if (ctrlDown) {
        if (sign < 0) {
            previousTrack();
        } else {
            nextTrack();
        }
    } else {
        seek(sign * 5);
    }
}

window.addEventListener("keydown", (ev) => {
    switch (ev.key) {
        case " ":
            togglePlaying();
            ev.preventDefault(); // don't scroll
            break;
        case "r":
            toggleRepeatOne();
            break;
        case "s":
            toggleShuffle();
            break;
        case "p":
            togglePreservePitch(true, true);
            break;

        case "Control":
        case "Meta":
            ctrlDown = true;
            break;
        // case "Shift":
        //     shiftDown = true;
        //     ev.preventDefault();
        //     break;

        case "ArrowUp":
            upDownArrows(1);
            ev.preventDefault(); // don't scroll or change a different slider than the one this hotkey controls
            break;
        case "ArrowDown":
            upDownArrows(-1);
            ev.preventDefault();
            break;
        case "ArrowLeft":
            leftRightArrows(-1);
            ev.preventDefault();
            break;
        case "ArrowRight":
            leftRightArrows(1);
            ev.preventDefault();
            break;
    }
});
window.addEventListener("keyup", (ev) => {
    switch (ev.key) {
        case "Control":
        case "Meta":
            ctrlDown = false;
            break;
        // case "Shift":
        //     shiftDown = false;
        //     break;
    }
});
window.addEventListener("focus", (ev) => {
    // if focus was switched with the key held down, we will never get the keyup event
    // this happens most easily when switching focus using the "Meta" key
    // technically, this will now be wrong in the reverse direction if the key is still held down when the user comes back... but that's a lot less likely
    ctrlDown = false;
    // shiftDown = false;
});

function setPlayRate(playRate: number, save = true, updateGUI = false) {
    settings.playRate = playRate;
    currentAudio.playbackRate = playRate;
    // number of decimal digits matches slider step
    playRateText.innerText = `${playRate.toFixed(2)}x speed`;

    if (save) {
        saveSettings(settings);
    }

    if (updateGUI) {
        playRateSlider.value = `${playRate}`;
    }

    setMediaSessionPositionState();
}

playRateSlider.addEventListener("input", ev => setPlayRate(Number(playRateSlider.value)));

function setPreservePitch(p: boolean, save = true, updateGUI = false) {
    settings.preservePitch = p;
    currentAudio.preservesPitch = p;

    if (save) {
        saveSettings(settings);
    }

    if (updateGUI) {
        preservePitchCheckbox.checked = p;
    }
}

function togglePreservePitch(save = true, updateGUI = false) {
    setPreservePitch(!currentAudio.preservesPitch, save, updateGUI);
}

preservePitchCheckbox.addEventListener("change", ev => setPreservePitch(preservePitchCheckbox.checked));

// album and playlist lists

const albumsDiv = document.getElementById("albums") as HTMLDivElement;
const albumList = document.getElementById("albumList") as HTMLUListElement;

const playlistsDiv = document.getElementById("playlists") as HTMLDivElement;
const playlistList = document.getElementById("playlistList") as HTMLUListElement;


async function loadAlbumList() {
    const albumIDs = await request.albumList();
    if (albumList.firstElementChild) {
        // remove "Loading..."
        albumList.removeChild(albumList.firstElementChild);
    }
    for (const albumID of albumIDs) {
        const a = albumList
            .appendChild(document.createElement("li"))
            .appendChild(document.createElement("a"));
        const { name, artist } = await request.albumMeta(albumID);
        a.innerText = `${name}${artist ? ` by ${artist}` : ""}`;
        a.addEventListener("click", async ev => {
            switchTrackSourceList(await request.albumItems(albumID));
        });
    }
}

async function loadPlaylistList() {
    const playlistIDs = await request.playlistList();
    if (playlistList.firstElementChild) {
        // remove "Loading..."
        playlistList.removeChild(playlistList.firstElementChild);
    }
    for (const playlistID of playlistIDs) {
        const a = playlistList
            .appendChild(document.createElement("li"))
            .appendChild(document.createElement("a"));
        const { name } = await request.playlistMeta(playlistID);
        a.innerText = name;
        a.addEventListener("click", async ev => {
            switchTrackSourceList(await request.playlistItems(playlistID));
        });
    }
}

// expensive, do these last
loadAlbumList();
loadPlaylistList();