// Evaluate this function expression in the client's code-mode tool orchestrator.
// It forwards only native MCP calls; no network client or credentials are used.
Object.assign(async function runValtallyImport({
  tools,
  toolNames,
  runner,
  plan,
  checkpoint,
  approvedPlan = false,
  progress = () => {},
}) {
  const quote = (value) => "'" + value.replaceAll("'", "'\\''") + "'";
  const execute = async (args) => {
    let result = await tools.exec_command(args);
    let output = result.output ?? '';
    while (result.session_id && result.exit_code === undefined) {
      if (typeof tools.write_stdin !== 'function') throw new Error('session_wait_unavailable');
      progress({ status: 'local_work' });
      result = await tools.write_stdin({
        session_id: result.session_id,
        chars: '',
        yield_time_ms: 30000,
        max_output_tokens: 100000,
      });
      output += result.output ?? '';
    }
    return { ...result, output };
  };
  const command = async (args) => {
    const result = await execute({
      cmd: ['node', runner, ...args].map(quote).join(' '),
      max_output_tokens: 100000,
    });
    if (result.exit_code !== 0 || /bytes omitted|tokens truncated/.test(result.output)) {
      // The runner emits only bounded codes on failure. Never echo a partial payload.
      let code = 'runner_or_relay_failed';
      try {
        code = JSON.parse(result.output).code ?? code;
      } catch {
        /* truncated */
      }
      throw new Error(code);
    }
    return JSON.parse(result.output);
  };
  const nonce = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
  const save = async (path, data) => {
    const result = await tools.apply_patch(
      '*** Begin Patch\n*** Add File: ' +
        path +
        '\n+' +
        JSON.stringify(data).split('\n').join('\n+') +
        '\n*** End Patch',
    );
    if (
      result?.isError ||
      result?.exit_code > 0 ||
      /(?:Error:|patch failed|Failed to)/i.test(
        typeof result === 'string' ? result : JSON.stringify(result),
      )
    )
      throw new Error('relay_file_write_failed');
    // Unique paths also make silent write failure fail closed at the next local read.
  };
  // Creating a private state directory is local and does not authorize any write.
  const prepared = await execute({
    cmd: 'umask 077\nmkdir -p ' + quote(checkpoint),
    max_output_tokens: 100,
  });
  if (prepared.exit_code !== 0) throw new Error('private_checkpoint_required');
  if ((await command(['status', checkpoint])).status === 'completed')
    return command(['next', plan, checkpoint]);
  const connectionTool = toolNames['valtally_connection'];
  if (!connectionTool || typeof tools[connectionTool] !== 'function')
    throw new Error('native_mcp_unavailable');
  const connectionPath = checkpoint + '/relay-connection-' + nonce + '.json';
  // One fresh identity check for each bridge invocation, including resumed imports.
  await save(connectionPath, await tools[connectionTool]({}));
  await command([
    'start',
    plan,
    checkpoint,
    '--connection',
    connectionPath,
    ...(approvedPlan ? ['--approved-plan'] : []),
  ]);
  let requests = 0,
    lastProgress = Date.now();
  while (true) {
    const next = await command(['poll', checkpoint]);
    if (next.status === 'local_work') {
      progress(next);
      continue;
    }
    if (next.status !== 'request') return next;
    const request = next.request;
    const native = toolNames[request.tool];
    if (!native || typeof tools[native] !== 'function') throw new Error('native_mcp_unavailable');
    // Unknown delivery leaves the durable pending request unchanged for the next run.
    const result = await tools[native](request.arguments);
    const responsePath = checkpoint + '/relay-response-' + nonce + '-' + request.id + '.json';
    await save(responsePath, result);
    await command(['publish', checkpoint, String(request.id), responsePath]);
    requests++;
    if (Date.now() - lastProgress >= 30000) {
      progress({ status: 'running', requests });
      lastProgress = Date.now();
    }
  }
}, {});
