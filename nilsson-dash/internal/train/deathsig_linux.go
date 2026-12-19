package train

import "syscall"

// dieWithParent has the kernel send the train SIGTERM if nilsson-dash dies
// without stopping it (killed, or its pane closed).
func dieWithParent(a *syscall.SysProcAttr) { a.Pdeathsig = syscall.SIGTERM }
