fn main() {
    #[cfg(windows)]
    {
        let mut res = winresource::WindowsResource::new();
        res.set_icon("assets/lapipdf.ico");
        res.set("ProductName", "LapiPDF");
        res.set("FileDescription", "LapiPDF - Lector y Editor PDF Open Source en Rust");
        res.set("LegalCopyright", "MIT / Apache-2.0");
        if let Err(e) = res.compile() {
            println!("cargo:warning=No se pudo incrustar el icono de Windows: {e}");
        }
    }
    println!("cargo:rerun-if-changed=assets/lapipdf.ico");
}
