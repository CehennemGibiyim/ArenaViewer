"""Asgari dosya hazırlık denetimi; model bütünlüğü veya güvenliği değildir."""
import os
import stat


def nonempty_regular_file(path):
    """Sembolik bağlantıların hedefi dahil dolu, normal dosya mı?

    İçeriğin doğru, güvenilir veya okunabilir olduğu kanıtlanmaz. İşlem ile
    sonradan kullanım arasındaki değişiklikler de engellenmez.
    """
    try:
        info = os.stat(path)
    except OSError:
        return False
    return stat.S_ISREG(info.st_mode) and info.st_size > 0
