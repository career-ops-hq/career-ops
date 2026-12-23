//go:build darwin

package main

func openWithDefaultApp(target string) error {
	if err := checkOpenTarget(target); err != nil {
		return err
	}
	return runOpenCommand("open", target)
}
