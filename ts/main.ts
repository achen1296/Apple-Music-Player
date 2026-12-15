"use strict";

import { clipboard, ipcMain, shell } from "electron";
import { app, BrowserWindow } from "electron/main";
import { ChildProcess, spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const BACKEND_PORT = 0xA91E; // hexspeak approximation of "Apple" which is also a valid port

let window: BrowserWindow | null = null;

function createWindow() {
    window = new BrowserWindow({
        show: false,
        webPreferences: {
            preload: path.join(__dirname, "preload.js"),
        },
        icon: path.join(__dirname, "assets", "icon.png"),
    });

    window.maximize();
    window.show();

    window.loadFile("index.html");
};

// protocol.registerSchemesAsPrivileged([
//     {
//         scheme: "app",
//         privileges: {
//             stream: true,
//             bypassCSP: true,
//         }
//     }
// ]);

let childProcess: ChildProcess | null = null;
const pendingRequests: ((data: string) => void)[] = [];
let pendingData = "";
let nextLength: number | null = null;

function spawnBackend() {
    if (childProcess) {
        return;
    }
    childProcess = spawn(
        "python",
        [
            "-u", // no stdio buffering
            path.join(__dirname, "electron_backend.py"),
            `${BACKEND_PORT}`,
        ]
    );
    if (!childProcess || !childProcess.stdin || !childProcess.stdout || !childProcess.stderr) {
        throw Error("couldn't spawn backend child process");
    }

    childProcess.stdout.on('data', (data: Buffer) => {
        const dataStr = data.toString();
        // console.log(`recv: ${dataStr}`);
        pendingData += dataStr;

        if (nextLength === null && pendingData.length >= 8) {
            nextLength = Number(pendingData.slice(0, 8));
        }
        if (nextLength !== null && pendingData.length >= 8 + nextLength) {
            pendingRequests.shift()?.(pendingData.slice(8, 8 + nextLength));
            pendingData = pendingData.slice(8 + nextLength);
            nextLength = null;
        }
    });

    childProcess.stderr.on('data', (data) => {
        console.error(data.toString());
    });

    childProcess.on("exit", (code) => {
        console.log(`child process exited with code ${code}`);
        app.quit();
    });
}

function killBackend() {
    if (childProcess) {
        childProcess.kill();
        childProcess = null;
    }
}

app.on("will-quit", killBackend);

async function backendRequest(url: string, body?: string) {
    // body usually JSON but no need to decode it on this end only to have to make it into a string again
    if (!childProcess || !childProcess.stdin) {
        throw Error("child process not ready");
    }

    let payload = url;
    if (body) {
        payload += ` ${body}`;
    }

    childProcess.stdin.write(`${payload.length}`.padStart(8, "0"));
    childProcess.stdin.write(payload);
    // console.log(`send: ${payload}`);

    return new Promise(resolve => {
        pendingRequests.push(resolve);
    });
}

function loadSettings(): any {
    let data: string = readFileSync("settings.json").toString();
    return JSON.parse(data as string);
}

function saveSettings(settings: any) {
    writeFileSync("settings.json", JSON.stringify(settings));
}

const showItemInFolder = shell.showItemInFolder;

const copyToClipboard = clipboard.writeText;

app.on("window-all-closed", () => {
    if (process.platform !== "darwin") {
        app.quit();
    }
});

if (!app.requestSingleInstanceLock()) {
    app.quit();
} else {
    app.on("second-instance", (event, commandLine, workingDirectory, additionalData) => {
        // Someone tried to run a second instance, we should focus our window.
        if (window) {
            if (window.isMinimized()) {
                window.restore();
            }
            window.focus();
        }
    });

    app.whenReady().then(() => {
        spawnBackend();

        ipcMain.handle("backendRequest", (ev, url: string, body?: string) => backendRequest(url, body));
        ipcMain.handle("loadSettings", (ev) => loadSettings());
        ipcMain.handle("saveSettings", (ev, settings: Object) => saveSettings(settings));
        ipcMain.handle("showItemInFolder", (ev, p: string) => showItemInFolder(p));
        ipcMain.handle("copyToClipboard", (ev, s: string) => copyToClipboard(s));

        createWindow();

        /* wanted to do this properly according to electron docs https://www.electronjs.org/docs/latest/tutorial/security#18-avoid-usage-of-the-file-protocol-and-prefer-usage-of-custom-protocols
        however, this led to some (the majority though not all) audio files having glitches like:
        - not being able to seek
        - not being able to loop
        so I gave up and used the file:// protocol which just works for both of these */
        /* protocol.handle("app", async (req) => {
            console.log(req);

            // use host to determine how to interpret the result, but the rest of the URL parsing is done on the Python side
            const { host } = new URL(req.url);

            const response = await backendRequest(req.url, await req.text());

            if (response.startsWith("error ")) {
                return new Response(response.slice("error ".length), {
                    status: 400,
                    headers: { "content-type": "text/html" }
                });
            }

            if (host === "trackFile" || host === "artwork") {
                let r = await net.fetch(pathToFileURL(response.toString()).toString());
                console.log(r);
                return r;
            } else {
            return new Response(response, {
                status: 200,
                headers: { "content-type": "text" }
            });
            }
        }); */

        app.on("activate", () => {
            if (BrowserWindow.getAllWindows().length === 0) {
                createWindow();
            }
        });

    });
}