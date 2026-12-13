import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "bun:test";
import { cfgDisabledProviders } from "@oh-my-pi/pi-coding-agent/config/model-settings";
import { resetSettingsForTest, Settings, settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import { registerExternalLoginProvider, unregisterExternalLoginProvider } from "@oh-my-pi/pi-ai/oauth";
import { SelectorController } from "@oh-my-pi/pi-coding-agent/modes/controllers/selector-controller";
import { initTheme } from "../src/ui/theme/service";
import { createInMemoryAuthStorage } from "./helpers/agent-session-setup";
import { createInteractiveModeContext } from "./helpers/interactive-mode-context";

const PROVIDER_ID = "selector-controller-external-test-provider";
const ENABLED_PROVIDER_ID = "selector-controller-enabled-external-test-provider";

function externalLoginContext() {
	const handoff: string[] = [];
	const ctx = createInteractiveModeContext({
		suspend: async <R>(run: () => Promise<R>): Promise<R> => {
			handoff.push("suspend");
			try {
				return await run();
			} finally {
				handoff.push("restore");
			}
		},
	});
	return { ctx, handoff };
}

describe("external login via the TUI provider selector", () => {
	beforeAll(async () => {
		await Settings.init({ inMemory: true });
		initTheme();
	});

	afterAll(() => {
		resetSettingsForTest();
	});

	afterEach(() => {
		unregisterExternalLoginProvider(PROVIDER_ID);
		unregisterExternalLoginProvider(ENABLED_PROVIDER_ID);
		cfgDisabledProviders.set(settings, []);
		vi.restoreAllMocks();
	});

	it("checks enabled external providers but does not run status commands for disabled providers", async () => {
		for (const id of [PROVIDER_ID, ENABLED_PROVIDER_ID]) {
			registerExternalLoginProvider({
				id,
				name: id,
				loginCommand: [process.execPath, "-e", "process.exit(0)"],
				statusCommand: [process.execPath, "-e", "process.exit(0)", id],
			});
		}
		cfgDisabledProviders.set(settings, [PROVIDER_ID]);
		const authStorage = createInMemoryAuthStorage();
		try {
			const ctx = createInteractiveModeContext({
				session: { modelRegistry: { authStorage, getApiKeyForProvider: async () => undefined } },
			});
			const spawn = vi.spyOn(Bun, "spawn");
			await new SelectorController(ctx).showOAuthSelector("login");
			const commands = spawn.mock.calls.map(([command]) => command);
			expect(commands.some(command => Array.isArray(command) && command.includes(PROVIDER_ID))).toBe(false);
			expect(commands.some(command => Array.isArray(command) && command.includes(ENABLED_PROVIDER_ID))).toBe(true);
		} finally {
			authStorage.close();
		}
	});

	it("reports success and presents it only once the status check confirms authentication", async () => {
		registerExternalLoginProvider({
			id: PROVIDER_ID,
			name: "Selector External Test",
			loginCommand: [process.execPath, "-e", "process.exit(0)"],
			statusCommand: [process.execPath, "-e", "process.exit(0)"],
		});
		const { ctx, handoff } = externalLoginContext();
		const controller = new SelectorController(ctx);
		await controller.showOAuthSelector("login", PROVIDER_ID);
		expect(handoff).toEqual(["suspend", "restore"]);
		expect(ctx.present).toHaveBeenCalledTimes(1);
		expect(ctx.showWarning).not.toHaveBeenCalled();
		expect(ctx.showError).not.toHaveBeenCalled();
	});

	it("never reports success for a nonzero exit code, and still restarts the ui", async () => {
		registerExternalLoginProvider({
			id: PROVIDER_ID,
			name: "Selector External Test",
			loginCommand: [process.execPath, "-e", "process.exit(7)"],
			statusCommand: [process.execPath, "-e", "process.exit(0)"],
		});
		const { ctx, handoff } = externalLoginContext();
		const controller = new SelectorController(ctx);
		await controller.showOAuthSelector("login", PROVIDER_ID);
		expect(handoff).toEqual(["suspend", "restore"]);
		expect(ctx.present).not.toHaveBeenCalled();
		expect(ctx.showWarning).toHaveBeenCalledWith(expect.stringContaining("exited with code 7"));
	});

	it("does not report success when the status check fails", async () => {
		registerExternalLoginProvider({
			id: PROVIDER_ID,
			name: "Selector External Test",
			loginCommand: [process.execPath, "-e", "process.exit(0)"],
			statusCommand: [process.execPath, "-e", "process.exit(1)"],
		});
		const { ctx, handoff } = externalLoginContext();
		await new SelectorController(ctx).showOAuthSelector("login", PROVIDER_ID);
		expect(handoff).toEqual(["suspend", "restore"]);
		expect(ctx.present).not.toHaveBeenCalled();
		expect(ctx.showWarning).toHaveBeenCalledWith(expect.stringContaining("status check did not confirm"));
	});

	it("restarts the ui from a finally block even when the login command fails to spawn", async () => {
		registerExternalLoginProvider({
			id: PROVIDER_ID,
			name: "Selector External Test",
			loginCommand: ["/no/such/external-login-binary-xyz"],
			statusCommand: [process.execPath, "-e", "process.exit(0)"],
		});
		const { ctx, handoff } = externalLoginContext();
		const controller = new SelectorController(ctx);
		await controller.showOAuthSelector("login", PROVIDER_ID);
		expect(handoff).toEqual(["suspend", "restore"]);
		expect(ctx.present).not.toHaveBeenCalled();
		expect(ctx.showError).toHaveBeenCalledWith(expect.stringContaining("Failed to run"));
	});
});
