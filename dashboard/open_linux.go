//go:build linux

package main

func openWithDefaultApp(target string) error {
	if err := checkOpenTarget(target); err != nil {
		return err
	}
	return runOpenCommand("xdg-open", target)
}
